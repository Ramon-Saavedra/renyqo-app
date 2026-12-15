// Run only with explicitly provisioned disposable PostgreSQL URLs; never with E2E_DATABASE_URL.
const assert = require('node:assert/strict');
const { test: nodeTest } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { Client } = require('pg');
const { verifyE2EDatabase, migrationChecksum } = require('./e2e-database.cjs');

nodeTest('disposable PostgreSQL safety and CLI integration', async (t) => {
  const url = process.env.E2E_SAFETY_TEST_DATABASE_URL;
  const alias = process.env.E2E_SAFETY_TEST_ALIAS_URL;
  assert.ok(
    url && alias,
    'Two explicitly isolated safety-test URLs are required',
  );
  assert.notEqual(
    url,
    process.env.E2E_DATABASE_URL,
    'Never use the persistent E2E target',
  );
  const client = new Client({ connectionString: url });
  await client.connect();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'renyqo-db-safety-'));
  t.after(async () => {
    await client.end();
    fs.rmSync(root, { recursive: true, force: true });
  });
  // Mandatory opt-in identity distinct from production/development credentials.
  assert.equal(
    (await client.query('SELECT current_user AS name')).rows[0].name,
    'safety',
  );
  if (
    !(
      await client.query("SELECT 1 FROM pg_database WHERE datname='renyqo_dev'")
    ).rowCount
  )
    await client.query('CREATE DATABASE renyqo_dev');
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.copyFileSync(
    path.join(__dirname, 'e2e-database.cjs'),
    path.join(root, 'scripts/e2e-database.cjs'),
  );
  fs.symlinkSync(
    path.resolve(__dirname, '../node_modules'),
    path.join(root, 'shared_modules'),
    'junction',
  );
  const cli = path.join(root, 'node_modules/prisma/build');
  fs.mkdirSync(cli, { recursive: true });
  const marker = path.join(root, 'prisma-invoked.json');
  // A deliberately destructive child proves that refusal happens BEFORE launch.
  fs.writeFileSync(
    path.join(cli, 'index.js'),
    `const fs=require('fs');const {Client}=require(${JSON.stringify(path.resolve(__dirname, '../node_modules/pg'))});(async()=>{fs.writeFileSync(${JSON.stringify(marker)},JSON.stringify({args:process.argv.slice(2),database:process.env.DATABASE_URL,migration:process.env.MIGRATION_DATABASE_URL}));const c=new Client({connectionString:process.env.DATABASE_URL});await c.connect();await c.query('DROP TABLE sentinel');await c.end();})().catch(()=>process.exitCode=1);`,
  );
  const sql = [
    'CREATE TABLE a(id integer);\n',
    'CREATE TABLE b(id integer);\n',
  ];
  const names = ['001_base', '002_sender'];
  for (let i = 0; i < names.length; i++) {
    const dir = path.join(root, 'prisma/migrations', names[i]);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'migration.sql'), sql[i]);
  }
  const records = names.map((name, i) => ({
    name,
    checksum: migrationChecksum(sql[i]),
    finished: true,
    rolledBack: false,
  }));
  async function seed(rows) {
    await client.query(
      'DROP TABLE IF EXISTS public._prisma_migrations; DROP TABLE IF EXISTS sentinel; CREATE TABLE sentinel(id integer); CREATE TABLE public._prisma_migrations(migration_name text, checksum text, finished_at timestamptz, rolled_back_at timestamptz, started_at timestamptz DEFAULT now())',
    );
    for (const r of rows)
      await client.query(
        'INSERT INTO public._prisma_migrations(migration_name,checksum,finished_at,rolled_back_at) VALUES($1,$2,$3,$4)',
        [
          r.name,
          r.checksum,
          r.finished ? '2026-01-01' : null,
          r.rolledBack ? '2026-01-02' : null,
        ],
      );
    if (fs.existsSync(marker)) fs.unlinkSync(marker);
  }
  async function run(command, overrides = {}) {
    return new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [path.join(root, 'scripts/e2e-database.cjs'), command],
        {
          cwd: root,
          env: {
            ...process.env,
            NODE_PATH: path.join(root, 'shared_modules'),
            E2E_DATABASE_URL: url,
            E2E_DATABASE_ALLOW_RESET: 'true',
            DATABASE_URL: url,
            MIGRATION_DATABASE_URL: url,
            APPLICATION_DATABASE_URL: '',
            DOCUMENT_WORKER_DATABASE_URL: '',
            ...overrides,
          },
          windowsHide: true,
        },
      );
      let output = '';
      child.stdout.on('data', (v) => (output += v));
      child.stderr.on('data', (v) => (output += v));
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, output }));
    });
  }
  await t.test(
    'server identity rejects DNS/port/proxy aliases of a development cluster',
    async () => {
      const development = new URL(alias);
      development.pathname = '/renyqo_dev';
      await assert.rejects(
        verifyE2EDatabase(url, [development.href]),
        /different PostgreSQL cluster/,
      );
    },
  );
  for (const [label, rows] of [
    ['divergent', [...records, { ...records[0], name: '009_removed' }]],
    ['checksum', [{ ...records[0], checksum: 'changed' }]],
    ['failed', [{ ...records[0], finished: false }]],
    ['rolled-back', [{ ...records[0], finished: false, rolledBack: true }]],
    ['duplicate', [records[0], records[0]]],
    ['non-prefix', [records[1]]],
  ])
    await t.test(label + ' refuses destructive child', async () => {
      await seed(rows);
      const result = await run('deploy');
      assert.equal(result.code, 2, result.output);
      assert.equal(fs.existsSync(marker), false);
      assert.equal(
        (await client.query("SELECT to_regclass('public.sentinel') AS name"))
          .rows[0].name,
        'sentinel',
      );
    });
  for (const [label, overrides] of [
    ['missing URL', { E2E_DATABASE_URL: '' }],
    ['invalid URL', { E2E_DATABASE_URL: 'invalid' }],
    [
      'development database',
      { E2E_DATABASE_URL: url.replace('/renyqo_e2e', '/renyqo_dev') },
    ],
    ['routing alias', { E2E_DATABASE_URL: url + '?host=localhost&port=5433' }],
    ['reset denied', { E2E_DATABASE_ALLOW_RESET: 'false' }],
    ['migration schema override', { E2E_DATABASE_URL: url + '?schema=shadow' }],
  ])
    await t.test(label + ' refuses before mutation', async () => {
      await seed([]);
      const result = await run('deploy', overrides);
      assert.equal(result.code, 1, result.output);
      assert.equal(fs.existsSync(marker), false);
    });
  await t.test(
    'status accepts a clean complete history without launching a child',
    async () => {
      await seed(records);
      const result = await run('status');
      assert.equal(result.code, 0, result.output);
      assert.match(result.output, /aligned=true/);
      assert.equal(fs.existsSync(marker), false);
    },
  );
  await t.test(
    'valid incomplete prefix pins BOTH Prisma URLs over inherited precedence',
    async () => {
      await seed([records[0]]);
      // The inherited migration URL names another database on a genuinely different cluster.
      const inherited = process.env.E2E_SAFETY_TEST_RESERVED_URL;
      assert.ok(inherited);
      const result = await run('deploy', { MIGRATION_DATABASE_URL: inherited });
      assert.equal(result.code, 0, result.output);
      const invocation = JSON.parse(fs.readFileSync(marker));
      assert.equal(invocation.database, url);
      assert.equal(invocation.migration, url);
      assert.deepEqual(invocation.args, ['migrate', 'deploy']);
      assert.equal(
        (await client.query("SELECT to_regclass('public.sentinel') AS name"))
          .rows[0].name,
        null,
      );
    },
  );
  await t.test(
    'a shadow search_path cannot hide divergent public history',
    async () => {
      await seed([{ ...records[0], checksum: 'changed' }]);
      await client.query(
        'DROP SCHEMA IF EXISTS shadow CASCADE; CREATE SCHEMA shadow; CREATE TABLE shadow._prisma_migrations (LIKE public._prisma_migrations)',
      );
      const result = await run('status', {
        E2E_DATABASE_URL: url + '?options=-csearch_path%3Dshadow',
      });
      assert.equal(result.code, 2, result.output);
      assert.equal(fs.existsSync(marker), false);
    },
  );
});
