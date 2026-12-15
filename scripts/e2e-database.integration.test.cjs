// Run only with explicitly provisioned disposable PostgreSQL URLs; never with E2E_DATABASE_URL.
const assert = require('node:assert/strict');
const { test: nodeTest } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { Client } = require('pg');
const net = require('node:net');
const { randomUUID } = require('node:crypto');
const {
  disposableIdentity,
  assertDisposableConnection,
} = require('./e2e-database-disposable.cjs');
const { verifyE2EDatabase, migrationChecksum } = require('./e2e-database.cjs');

nodeTest('disposable PostgreSQL safety and CLI integration', async (t) => {
  const url = process.env.E2E_SAFETY_TEST_DATABASE_URL;
  assert.ok(
    url,
    'An explicitly attested disposable PostgreSQL URL is required',
  );
  const expected = disposableIdentity(process.env.E2E_SAFETY_TEST_CONTAINER_ID);
  const client = new Client({ connectionString: url });
  await client.connect();
  let owned = false,
    root;
  const sockets = new Set();
  const endpoint = new URL(url);
  const proxy = net.createServer((socket) => {
    const upstream = net.connect(
      Number(endpoint.port || 5432),
      endpoint.hostname,
    );
    for (const stream of [socket, upstream]) {
      sockets.add(stream);
      stream.on('close', () => sockets.delete(stream));
      stream.on('error', () => {
        socket.destroy();
        upstream.destroy();
      });
    }
    socket.pipe(upstream);
    upstream.pipe(socket);
  });
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    if (proxy.listening) await new Promise((resolve) => proxy.close(resolve));
    if (owned) {
      await assertDisposableConnection(client, expected);
      await client.query('SET default_transaction_read_only = off');
      await client.query(
        'DROP TABLE IF EXISTS public._prisma_migrations, public.sentinel, public._e2e_safety_capability; DROP SCHEMA IF EXISTS shadow CASCADE',
      );
    }
    await client.end();
    if (root) {
      assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
      assert.ok(path.basename(root).startsWith('renyqo-db-safety-'));
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
  await assertDisposableConnection(client, expected, true);
  owned = true;
  await client.query('SET default_transaction_read_only = off');
  const nonce = randomUUID();
  await client.query(
    'CREATE TABLE public._e2e_safety_capability(nonce text PRIMARY KEY)',
  );
  await client.query('INSERT INTO public._e2e_safety_capability VALUES($1)', [
    nonce,
  ]);
  await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  const alias = new URL(url);
  alias.hostname = 'localhost';
  alias.port = String(proxy.address().port);
  root = fs.mkdtempSync(path.join(os.tmpdir(), "renyqo-db-safety-quote'-"));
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
  fs.copyFileSync(
    path.join(__dirname, 'fixtures/e2e-database-prisma.cjs'),
    path.join(cli, 'index.js'),
  );
  assert.equal(
    fs.readFileSync(path.join(cli, 'index.js'), 'utf8'),
    fs.readFileSync(
      path.join(__dirname, 'fixtures/e2e-database-prisma.cjs'),
      'utf8',
    ),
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
  async function run(command, overrides = {}, directFixture = false) {
    return new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        directFixture
          ? [path.join(cli, 'index.js'), 'migrate', 'deploy']
          : [path.join(root, 'scripts/e2e-database.cjs'), command],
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
            E2E_SAFETY_PRISMA_FIXTURE: JSON.stringify({
              cluster: expected.cluster,
              nonce,
            }),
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
      development.pathname = '/postgres';
      await assert.rejects(
        verifyE2EDatabase(url, [development.href], null),
        /different PostgreSQL cluster/,
      );
    },
  );
  await t.test(
    'binding refuses a same-cluster proxy without writing trust',
    async () => {
      const reserved = new URL(alias);
      reserved.pathname = '/postgres';
      const result = await run('bind', {
        MIGRATION_DATABASE_URL: reserved.href,
      });
      assert.equal(result.code, 1, result.output);
      assert.equal(
        fs.existsSync(
          path.join(root, '.local-runtime/e2e-database-isolation.json'),
        ),
        false,
      );
    },
  );
  await t.test(
    'binding records a live dedicated CI target without a development dependency',
    async () => {
      const result = await run('bind');
      assert.equal(result.code, 0, result.output);
      const binding = JSON.parse(
        fs.readFileSync(
          path.join(root, '.local-runtime/e2e-database-isolation.json'),
        ),
      );
      assert.equal(binding.target.cluster, expected.cluster);
      assert.deepEqual(binding.reserved, []);
    },
  );
  await t.test(
    'unknown offline reserved endpoint cannot use unrelated bound evidence',
    async () => {
      const result = await run('status', {
        MIGRATION_DATABASE_URL: 'postgresql://unknown@127.0.0.1:1/postgres',
      });
      assert.equal(result.code, 1, result.output);
      assert.equal(fs.existsSync(marker), false);
    },
  );
  await t.test(
    'occupied databases are rejected even with the correct disposable cluster',
    async () => {
      try {
        await assert.rejects(
          assertDisposableConnection(client, expected, true),
          /fresh empty database/,
        );
      } finally {
        await client.query('SET default_transaction_read_only = off');
      }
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
      // An inherited Prisma schema override must not control the child's target.
      const inherited = url + '?schema=incorrect_migration_precedence';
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
  for (const [name, overrides] of [
    [
      'wrong cluster',
      { E2E_SAFETY_PRISMA_FIXTURE: JSON.stringify({ cluster: '0', nonce }) },
    ],
    [
      'wrong capability',
      {
        E2E_SAFETY_PRISMA_FIXTURE: JSON.stringify({
          cluster: expected.cluster,
          nonce: 'not-the-capability',
        }),
      },
    ],
    [
      'other database alias',
      {
        DATABASE_URL: alias.href.replace('/renyqo_e2e', '/postgres'),
        MIGRATION_DATABASE_URL: alias.href.replace('/renyqo_e2e', '/postgres'),
      },
    ],
  ])
    await t.test('static child independently refuses ' + name, async () => {
      await seed([records[0]]);
      const result = await run('deploy', overrides, true);
      assert.equal(result.code, 1, result.output);
      assert.equal(fs.existsSync(marker), true);
      assert.equal(
        (await client.query("SELECT to_regclass('public.sentinel') AS name"))
          .rows[0].name,
        'sentinel',
      );
    });
  await t.test(
    'identity metadata cannot be spoofed through a user search_path',
    async () => {
      await client.query(
        "CREATE TYPE shadow.fake_control AS (system_identifier bigint); CREATE FUNCTION shadow.pg_control_system() RETURNS shadow.fake_control LANGUAGE sql AS 'SELECT ROW(0)::shadow.fake_control'",
      );
      const observed = await verifyE2EDatabase(
        url + '?options=-csearch_path%3Dshadow%2Cpg_catalog',
        [],
        null,
      );
      assert.equal(observed.cluster, expected.cluster);
    },
  );
});
