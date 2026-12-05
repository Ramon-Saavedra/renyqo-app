'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test: nodeTest } = require('node:test');
const { Client } = require('pg');
const {
  classifyProvisionFailure,
  reportProvisionFailure,
} = require('./provision-failure.cjs');

const root = join(__dirname, '..');
const secret = 'probe-secret-value';

function capture(scope, error) {
  const lines = [];
  const write = console.error;
  const previous = process.exitCode;
  console.error = (line) => lines.push(String(line));
  try {
    reportProvisionFailure(scope, error);
    return lines;
  } finally {
    console.error = write;
    process.exitCode = previous;
  }
}

function runProvision(script, env) {
  return spawnSync(process.execPath, [join('scripts', script)], {
    cwd: root,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    timeout: 15000,
  });
}

function assertClosedFailure(result, category, leaked) {
  assert.equal(result.status, 1);
  assert.match(result.stderr, new RegExp(`reason=${category}`));
  assert.doesNotMatch(result.stderr, /completed/i);
  assert.equal(result.stderr.includes(leaked), false);
  assert.equal(result.stdout.includes(leaked), false);
  assert.doesNotMatch(result.stderr, /postgresql:\/\//i);
  assert.doesNotMatch(result.stderr, /\bat\s+\S+/);
}

nodeTest(
  'classifies controlled failures without echoing sensitive text',
  () => {
    assert.deepEqual(
      classifyProvisionFailure(new Error('Unsafe existing application role')),
      { category: 'privilege', code: '' },
    );
    const leaked = new Error(
      `password=${secret} postgresql://ci:${secret}@db/renyqo SELECT token`,
    );
    leaked.code = '28P01';
    assert.deepEqual(classifyProvisionFailure(leaked), {
      category: 'authentication',
      code: '28P01',
    });
    const reported = capture('application', leaked);
    assert.deepEqual(reported, [
      'Application runtime provisioning failed; no credential fallback is permitted. reason=authentication code=28P01',
    ]);
    const unexpected = new Error(`GRANT SECRET ${secret} ON table`);
    unexpected.code = '42601';
    const worker = capture('worker', unexpected);
    assert.deepEqual(worker, [
      'Document worker credential provisioning failed. reason=unexpected code=42601',
    ]);
    assert.equal(worker[0].includes(secret), false);
    for (const message of [
      'Unsafe application grant role',
      'Unsafe application role graph',
    ]) {
      const grant = new Error(message);
      grant.code = 'P0001';
      assert.deepEqual(classifyProvisionFailure(grant), {
        category: 'privilege',
        code: 'P0001',
      });
      const reportedGrant = capture('application', grant);
      assert.deepEqual(reportedGrant, [
        'Application runtime provisioning failed; no credential fallback is permitted. reason=privilege code=P0001',
      ]);
      assert.equal(reportedGrant[0].includes(message), false);
    }
    const unrelated = new Error(
      `Unsafe application grant role ${secret} postgresql://ci:${secret}@db/renyqo`,
    );
    unrelated.code = 'P0001';
    const unrelatedReport = capture('application', unrelated);
    assert.deepEqual(unrelatedReport, [
      'Application runtime provisioning failed; no credential fallback is permitted. reason=unexpected code=P0001',
    ]);
    assert.equal(unrelatedReport[0].includes(secret), false);
  },
);

nodeTest('keeps privilege verification ahead of a successful provision', () => {
  const application = readFileSync(
    join(__dirname, 'provision-application-runtime.cjs'),
    'utf8',
  );
  const worker = readFileSync(
    join(__dirname, 'provision-document-worker.cjs'),
    'utf8',
  );
  assert.ok(
    application.indexOf('Unsafe existing application role') <
      application.indexOf('Application runtime provisioned'),
  );
  assert.ok(
    application.indexOf('Unsafe application object privileges') <
      application.indexOf('COMMIT'),
  );
  assert.ok(
    worker.indexOf('document-worker-privileges.sql') < worker.indexOf('COMMIT'),
  );
  assert.ok(
    worker.indexOf('Unsafe existing worker object privileges') <
      worker.indexOf('COMMIT'),
  );
  assert.equal(application.includes('error.message'), false);
  assert.equal(worker.includes('error.message'), false);
  assert.equal(application.includes('error.stack'), false);
  assert.equal(worker.includes('error.stack'), false);
});

nodeTest('configuration and connection failures stay closed', () => {
  const configured = runProvision('provision-application-runtime.cjs', {
    MIGRATION_DATABASE_URL: `postgresql://same:${secret}@127.0.0.1:1/renyqo_e2e`,
    APPLICATION_DATABASE_URL: `postgresql://same:other-${secret}@127.0.0.1:1/renyqo_e2e`,
  });
  assertClosedFailure(configured, 'configuration', secret);

  const connected = runProvision('provision-document-worker.cjs', {
    MIGRATION_DATABASE_URL: `postgresql://deploy:${secret}@127.0.0.1:1/renyqo_e2e`,
    DOCUMENT_WORKER_DATABASE_URL: `postgresql://worker:worker-${secret}@127.0.0.1:1/renyqo_e2e`,
  });
  assertClosedFailure(connected, 'connection', secret);
  assert.match(connected.stderr, /code=ECONNREFUSED/);
});

function diagnosticTarget() {
  const raw = process.env.PROVISION_DIAGNOSTIC_URL;
  if (!raw) return null;
  const url = new URL(raw);
  const database = decodeURIComponent(url.pathname.slice(1));
  if (database === 'renyqo_dev' || url.port === '5433' || url.port === '5434') {
    throw new Error(
      'Refusing provisioning diagnostics against a persistent local database',
    );
  }
  return raw;
}

function quoteIdent(value) {
  if (!/^[a-z0-9_]+$/.test(value)) throw new Error('Unsafe probe identifier');
  return `"${value}"`;
}

function provisionApplication(target) {
  const runtime = new URL(target);
  runtime.username = `probe_${randomBytes(6).toString('hex')}`;
  runtime.password = secret;
  return runProvision('provision-application-runtime.cjs', {
    MIGRATION_DATABASE_URL: target,
    APPLICATION_DATABASE_URL: runtime.toString(),
  });
}

function assertSqlPrivilegeFailure(result) {
  assertClosedFailure(result, 'privilege', secret);
  assert.match(result.stderr, /code=P0001/);
  assert.equal(result.stderr.includes('Unsafe application grant role'), false);
  assert.equal(result.stderr.includes('Unsafe application role graph'), false);
}

async function withApplicationGrantFailure(target, attribute) {
  const client = new Client({ connectionString: target });
  await client.connect();
  const extra = `probe_${randomBytes(6).toString('hex')}`;
  try {
    await client.query(`DO $$ BEGIN
      IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='renyqo_application_runtime') THEN
        CREATE ROLE renyqo_application_runtime NOLOGIN NOSUPERUSER NOBYPASSRLS;
      END IF;
    END $$`);
    if (attribute === 'LOGIN') {
      await client.query('ALTER ROLE renyqo_application_runtime LOGIN');
    } else {
      await client.query(
        'ALTER ROLE renyqo_application_runtime NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB',
      );
      await client.query(`CREATE ROLE ${quoteIdent(extra)} NOLOGIN`);
      await client.query(
        `GRANT ${quoteIdent(extra)} TO renyqo_application_runtime`,
      );
    }
    try {
      assertSqlPrivilegeFailure(provisionApplication(target));
    } finally {
      if (attribute === 'LOGIN') {
        await client.query(
          'ALTER ROLE renyqo_application_runtime NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB',
        );
      } else {
        await client.query(
          `REVOKE ${quoteIdent(extra)} FROM renyqo_application_runtime`,
        );
        await client.query(`DROP ROLE ${quoteIdent(extra)}`);
      }
    }
    const [role] = (
      await client.query(
        `SELECT rolcanlogin OR rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb AS unsafe,
                EXISTS(SELECT FROM pg_roles p WHERE p.rolname NOT IN('renyqo_application_runtime','renyqo_workspace_runtime')
                  AND pg_has_role('renyqo_application_runtime', p.oid, 'MEMBER')) AS extra
         FROM pg_roles WHERE rolname='renyqo_application_runtime'`,
      )
    ).rows;
    assert.equal(role.unsafe, false);
    assert.equal(role.extra, false);
  } finally {
    await client.end();
  }
}

async function withProbe(attributes, run) {
  const target = diagnosticTarget();
  const name = `probe_${randomBytes(6).toString('hex')}`;
  const client = new Client({ connectionString: target });
  await client.connect();
  try {
    await client.query(
      `CREATE ROLE ${quoteIdent(name)} WITH LOGIN ${attributes} PASSWORD '${secret}'`,
    );
    try {
      await run(name);
    } finally {
      await client
        .query(
          `REVOKE renyqo_application_runtime, renyqo_workspace_runtime, renyqo_document_worker FROM ${quoteIdent(name)}`,
        )
        .catch(() => undefined);
      await client.query(`DROP ROLE ${quoteIdent(name)}`);
    }
  } finally {
    await client.end();
  }
}

nodeTest(
  'authentication and privilege failures remain fail-closed',
  async (t) => {
    const target = diagnosticTarget();
    if (!target) {
      t.skip('PROVISION_DIAGNOSTIC_URL is not set');
      return;
    }
    const admin = new URL(target);
    const wrong = new URL(target);
    wrong.password = secret;
    const runtime = new URL(target);
    runtime.username = 'probe_runtime';
    runtime.password = `runtime-${secret}`;
    const authenticated = runProvision('provision-application-runtime.cjs', {
      MIGRATION_DATABASE_URL: wrong.toString(),
      APPLICATION_DATABASE_URL: runtime.toString(),
    });
    assertClosedFailure(authenticated, 'authentication', secret);
    assert.match(authenticated.stderr, /code=28P01/);
    assert.equal(authenticated.stderr.includes(admin.password), false);

    await withApplicationGrantFailure(target, 'LOGIN');
    await withApplicationGrantFailure(target, 'graph');

    await withProbe('SUPERUSER', (name) => {
      const application = new URL(target);
      application.username = name;
      application.password = secret;
      const result = runProvision('provision-application-runtime.cjs', {
        MIGRATION_DATABASE_URL: target,
        APPLICATION_DATABASE_URL: application.toString(),
      });
      assertClosedFailure(result, 'privilege', secret);
      const worker = runProvision('provision-document-worker.cjs', {
        MIGRATION_DATABASE_URL: target,
        DOCUMENT_WORKER_DATABASE_URL: application.toString(),
      });
      assertClosedFailure(worker, 'privilege', secret);
    });
  },
);
