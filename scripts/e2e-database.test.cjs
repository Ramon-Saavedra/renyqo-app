const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test: nodeTest } = require('node:test');
const {
  validateDisposableContainer,
} = require('./e2e-database-disposable.cjs');
const {
  assertDedicatedE2EDatabase,
  classifyMigrationHistory,
  databaseEndpoint,
  migrationChecksum,
  resolvedConfiguration,
  boundReservedCluster,
  isUnavailableTransport,
  readIsolationBinding,
} = require('./e2e-database.cjs');

const e2e =
  'postgresql://renyqo:secret@localhost:5434/renyqo_e2e?schema=public';
const development =
  'postgresql://renyqo:secret@localhost:5433/renyqo_dev?schema=public';

nodeTest(
  'CI service admission requires independent ownership, fresh metadata and disposable mounts',
  () => {
    const id = 'a'.repeat(64),
      env = {
        GITHUB_ACTIONS: 'true',
        GITHUB_JOB: 'e2e-shards',
        E2E_SAFETY_CI_SERVICE_ID: id,
      };
    const descriptor = {
      Id: id,
      Name: '/actions_postgres',
      State: { Running: true },
      Config: { Labels: {}, Env: ['POSTGRES_USER=ci'] },
      HostConfig: {},
      Created: new Date().toISOString(),
      Mounts: [{ Type: 'volume', Name: 'b'.repeat(64) }],
    };
    assert.equal(validateDisposableContainer(id, descriptor, env), 'ci');
    for (const change of [
      {
        Config: {
          ...descriptor.Config,
          Labels: { 'com.docker.compose.project': 'development' },
        },
      },
      { Name: '/renyqo-app-e2e-db-1' },
      { Name: '/renyqo-runtime-db-1' },
      { Created: new Date(Date.now() - 31 * 60_000).toISOString() },
      { Mounts: [{ Type: 'volume', Name: 'persistent_data' }] },
      { Mounts: [{ Type: 'bind', Name: 'workspace' }] },
    ])
      assert.throws(() =>
        validateDisposableContainer(id, { ...descriptor, ...change }, env),
      );
    assert.throws(() => validateDisposableContainer(id, descriptor, {}));
    assert.throws(() =>
      validateDisposableContainer('--unsafe', descriptor, env),
    );
  },
);

nodeTest(
  'local admission requires its explicit purpose and tmpfs, not a safety login or URL label',
  () => {
    const id = 'c'.repeat(64),
      descriptor = {
        Id: id,
        Name: '/owned_test',
        State: { Running: true },
        Config: {
          Labels: { 'io.renyqo.purpose': 'e2e-database-safety' },
          Env: ['POSTGRES_USER=safety'],
        },
        HostConfig: { Tmpfs: { '/var/lib/postgresql/data': '' } },
        Created: new Date().toISOString(),
        Mounts: [],
      };
    assert.equal(validateDisposableContainer(id, descriptor, {}), 'safety');
    assert.throws(() =>
      validateDisposableContainer(id, { ...descriptor, HostConfig: {} }, {}),
    );
    assert.throws(() =>
      validateDisposableContainer(
        id,
        { ...descriptor, Config: { ...descriptor.Config, Labels: {} } },
        {},
      ),
    );
  },
);

nodeTest(
  'bound identity is usable only for the verified target and known reserved endpoints',
  () => {
    const target = { database: 'renyqo_e2e', cluster: '100' };
    const endpoint = { host: 'loopback', port: '5433' };
    const binding = {
      version: 1,
      target,
      reserved: [{ ...endpoint, cluster: '200' }],
    };
    assert.equal(boundReservedCluster(binding, target, endpoint), '200');
    assert.equal(
      boundReservedCluster(binding, target, { ...endpoint, port: '9999' }),
      null,
    );
    assert.equal(boundReservedCluster(null, target, endpoint), null);
    assert.throws(
      () =>
        boundReservedCluster(binding, { ...target, cluster: '200' }, endpoint),
      /identity changed/,
    );
    assert.throws(
      () =>
        boundReservedCluster(
          { ...binding, reserved: [{ ...endpoint, cluster: '100' }] },
          target,
          endpoint,
        ),
      /Invalid/,
    );
  },
);

nodeTest(
  'only known transport downtime may use bound evidence; authorization and unknown failures stay closed',
  () => {
    for (const code of [
      'ECONNREFUSED',
      'ETIMEDOUT',
      'EHOSTUNREACH',
      'ENETUNREACH',
      'ENOTFOUND',
      'ECONNRESET',
      '57P03',
    ])
      assert.equal(isUnavailableTransport({ code }), true);
    for (const code of ['28P01', '28000', '42501', '3D000', 'P0001', 'XX000'])
      assert.equal(isUnavailableTransport({ code }), false);
    assert.equal(isUnavailableTransport(new Error('timeout expired')), true);
    assert.equal(
      isUnavailableTransport(new Error('unknown connection failure')),
      false,
    );
  },
);

nodeTest(
  'missing binding is not implicit trust and corrupt binding fails closed',
  () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'renyqo-e2e-binding-'));
    try {
      const file = path.join(root, 'identity.json');
      assert.equal(readIsolationBinding(file), null);
      fs.writeFileSync(file, '{"version":1}');
      assert.throws(
        () => readIsolationBinding(file),
        /Invalid E2E isolation binding/,
      );
      fs.writeFileSync(file, 'invalid JSON');
      assert.throws(
        () => readIsolationBinding(file),
        /Invalid E2E isolation binding/,
      );
    } finally {
      assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);

nodeTest('loopback identities ignore credentials and the schema query', () => {
  assert.deepEqual(databaseEndpoint(e2e), {
    host: 'loopback',
    port: '5434',
    database: 'renyqo_e2e',
  });
  assert.deepEqual(
    databaseEndpoint('postgresql://renyqo:secret@127.0.0.1/renyqo_e2e'),
    { host: 'loopback', port: '5432', database: 'renyqo_e2e' },
  );
  assert.equal(JSON.stringify(databaseEndpoint(e2e)).includes('secret'), false);
});

nodeTest(
  'accepts the persistent E2E port beside a development database',
  () => {
    assert.doesNotThrow(() =>
      assertDedicatedE2EDatabase(e2e, [development, development]),
    );
  },
);

nodeTest('rejects an E2E-named database on the development server', () => {
  assert.throws(
    () =>
      assertDedicatedE2EDatabase(
        'postgresql://renyqo:secret@127.0.0.1:5433/renyqo_e2e',
        ['postgresql://renyqo:secret@[::1]:5433/renyqo_dev'],
      ),
    /different server endpoint/,
  );
});

nodeTest('rejects development, staging and production database names', () => {
  for (const database of ['renyqo_dev', 'staging_e2e', 'production_e2e']) {
    assert.throws(
      () =>
        assertDedicatedE2EDatabase(
          `postgresql://renyqo:secret@localhost:5434/${database}`,
          [],
        ),
      /renyqo_e2e/,
    );
  }
});

nodeTest('allows CI when every configured URL already names renyqo_e2e', () => {
  const ci = 'postgresql://ci:ci@localhost:5432/renyqo_e2e';
  assert.doesNotThrow(() => assertDedicatedE2EDatabase(ci, [ci]));
});

nodeTest('checksums migration bytes without trimming them', () => {
  assert.equal(migrationChecksum('SELECT 1;\n').length, 64);
  assert.notEqual(
    migrationChecksum('SELECT 1;\n'),
    migrationChecksum('SELECT 1;'),
  );
});

nodeTest(
  'a clean migration prefix is deployable and divergent history is not',
  () => {
    const files = [
      { name: '001_base', checksum: 'aaa' },
      { name: '002_sender', checksum: 'bbb' },
    ];
    const pending = classifyMigrationHistory(
      [
        {
          name: '001_base',
          checksum: 'aaa',
          finished: true,
          rolledBack: false,
        },
      ],
      files,
    );
    assert.deepEqual(pending.missing, ['002_sender']);
    assert.equal(pending.deployable, true);

    const divergent = classifyMigrationHistory(
      [
        {
          name: '001_base',
          checksum: 'changed',
          finished: true,
          rolledBack: false,
        },
        {
          name: '009_removed',
          checksum: 'ccc',
          finished: true,
          rolledBack: false,
        },
        {
          name: '002_sender',
          checksum: '',
          finished: false,
          rolledBack: true,
        },
      ],
      files,
    );
    assert.deepEqual(divergent.checksumMismatches, ['001_base']);
    assert.deepEqual(divergent.unexpected, ['009_removed']);
    assert.deepEqual(divergent.unresolved, ['002_sender']);
    assert.equal(divergent.deployable, false);
  },
);

nodeTest(
  'process environment overrides the env file for the E2E target',
  () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'renyqo-e2e-db-'));
    const e2eFile = 'postgresql://renyqo:secret@localhost:5434/renyqo_e2e';
    const e2eEnv = 'postgresql://renyqo:secret@localhost:5432/renyqo_e2e';
    const development = 'postgresql://renyqo:secret@localhost:5433/renyqo_dev';
    try {
      fs.writeFileSync(
        path.join(root, '.env'),
        `E2E_DATABASE_URL=${e2eFile}\nMIGRATION_DATABASE_URL=${development}\n`,
      );
      const fromFile = resolvedConfiguration({}, root);
      assert.equal(databaseEndpoint(fromFile.e2eUrl).port, '5434');
      assert.equal(fromFile.allowReset, false);
      assert.equal(fromFile.reservedUrls.length, 1);
      const fromEnv = resolvedConfiguration(
        {
          E2E_DATABASE_URL: e2eEnv,
          E2E_DATABASE_ALLOW_RESET: 'true',
          MIGRATION_DATABASE_URL: development,
        },
        root,
      );
      assert.equal(databaseEndpoint(fromEnv.e2eUrl).port, '5432');
      assert.equal(fromEnv.allowReset, true);
      assert.doesNotThrow(() =>
        assertDedicatedE2EDatabase(fromEnv.e2eUrl, fromEnv.reservedUrls),
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);

nodeTest('duplicate migration records are not deployable', () => {
  const files = [{ name: '001_base', checksum: 'aaa' }];
  const history = classifyMigrationHistory(
    [
      { name: '001_base', checksum: 'aaa', finished: true, rolledBack: false },
      { name: '001_base', checksum: 'aaa', finished: true, rolledBack: false },
    ],
    files,
  );
  assert.deepEqual(history.duplicateNames, ['001_base']);
  assert.equal(history.deployable, false);
});

nodeTest(
  'strict URLs reject malformed destinations and normalize local aliases',
  () => {
    for (const url of [
      '',
      'invalid',
      'https://localhost/renyqo_e2e',
      'postgresql:///renyqo_e2e',
      'postgresql://localhost/a/renyqo_e2e',
      'postgresql://localhost/renyqo_e2e#fragment',
    ])
      assert.throws(() => databaseEndpoint(url));
    for (const host of [
      'localhost.',
      '127.1',
      '2130706433',
      '[::ffff:127.0.0.1]',
    ])
      assert.throws(
        () =>
          assertDedicatedE2EDatabase(`postgresql://x@${host}:5433/renyqo_e2e`, [
            development,
          ]),
        /different server endpoint/,
      );
  },
);

nodeTest('a hole before an applied migration is not a clean prefix', () => {
  const files = ['001', '002', '003'].map((name) => ({ name, checksum: name }));
  const records = ['001', '003'].map((name) => ({
    name,
    checksum: name,
    finished: true,
    rolledBack: false,
  }));
  assert.equal(classifyMigrationHistory(records, files).deployable, false);
});

nodeTest(
  'connection routing query aliases cannot bypass endpoint guards',
  () => {
    for (const query of [
      'host=localhost&port=5433',
      'hostaddr=127.0.0.1',
      'service=development',
    ]) {
      assert.throws(() =>
        assertDedicatedE2EDatabase(`${e2e}&${query}`, [development]),
      );
    }
  },
);

nodeTest(
  'empty process values do not fall back to a stored privileged target',
  () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'renyqo-e2e-empty-'));
    try {
      fs.writeFileSync(
        path.join(root, '.env'),
        `E2E_DATABASE_URL=${e2e}\nE2E_DATABASE_ALLOW_RESET=true\n`,
      );
      const config = resolvedConfiguration(
        { E2E_DATABASE_URL: '', E2E_DATABASE_ALLOW_RESET: '' },
        root,
      );
      assert.equal(config.e2eUrl, '');
      assert.equal(config.allowReset, false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);
