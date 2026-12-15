'use strict';

const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');
const dotenv = require('dotenv');

const E2E_DATABASE_NAME = 'renyqo_e2e';
const ROOT = path.join(__dirname, '..');

function databaseEndpoint(databaseUrl) {
  let parsed;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    throw new Error('Database URL must be a valid PostgreSQL URL.');
  }
  if (parsed.protocol !== 'postgresql:' && parsed.protocol !== 'postgres:') {
    throw new Error('Database URL must be a valid PostgreSQL URL.');
  }
  if (!parsed.hostname || parsed.hash)
    throw new Error('Database URL must name a TCP host without a fragment.');
  for (const key of parsed.searchParams.keys()) {
    if (
      [
        'host',
        'hostaddr',
        'port',
        'service',
        'servicefile',
        'dbname',
        'database',
      ].includes(key.toLowerCase())
    ) {
      throw new Error(
        'Database URL connection routing overrides are not allowed.',
      );
    }
  }
  const database = decodeURIComponent(parsed.pathname.slice(1));
  if (!database) throw new Error('Database URL must name a database.');
  if (database.includes('/'))
    throw new Error('Database URL must name a single database.');
  let hostname = decodeURIComponent(parsed.hostname)
    .toLowerCase()
    .replaceAll(/^\[|\]$/g, '')
    .replace(/\.$/, '');
  // WHATWG's special-host parser canonicalizes numeric IPv4 aliases (127.1,
  // integer/octal forms). Remaining DNS/NAT aliases are checked by cluster ID.
  try {
    hostname = new URL(
      `http://${hostname.includes(':') ? `[${hostname}]` : hostname}`,
    ).hostname.replaceAll(/^\[|\]$/g, '');
  } catch {
    throw new Error('Database URL host is invalid.');
  }
  return {
    host:
      hostname === 'localhost' ||
      /^127\./.test(hostname) ||
      hostname === '::1' ||
      hostname === '::ffff:7f00:1'
        ? 'loopback'
        : hostname,
    port: parsed.port || '5432',
    database,
  };
}

function assertDedicatedE2EDatabase(databaseUrl, reservedUrls = []) {
  const target = databaseEndpoint(databaseUrl);
  if (target.database.toLowerCase() !== E2E_DATABASE_NAME) {
    throw new Error(
      `E2E commands require a database named "${E2E_DATABASE_NAME}".`,
    );
  }
  for (const reservedUrl of reservedUrls) {
    if (!reservedUrl) continue;
    const reserved = databaseEndpoint(reservedUrl);
    if (reserved.database.toLowerCase() === E2E_DATABASE_NAME) continue;
    if (reserved.host === target.host && reserved.port === target.port) {
      throw new Error(
        'E2E database must use a different server endpoint from development and migration databases.',
      );
    }
  }
}

function classifyMigrationHistory(records, files) {
  const checksums = new Map(files.map((file) => [file.name, file.checksum]));
  const counts = new Map();
  for (const record of records) {
    counts.set(record.name, (counts.get(record.name) ?? 0) + 1);
  }
  const duplicateNames = [...counts]
    .filter(([, count]) => count > 1)
    .map(([name]) => name);
  const finished = records.filter(
    (record) => record.finished && !record.rolledBack,
  );
  const finishedNames = new Set(finished.map((record) => record.name));
  const unresolved = records
    .filter((record) => !record.finished || record.rolledBack)
    .map((record) => record.name);
  const missing = files
    .filter((file) => !finishedNames.has(file.name))
    .map((file) => file.name);
  const unexpected = [...finishedNames].filter((name) => !checksums.has(name));
  const checksumMismatches = finished
    .filter(
      (record) =>
        checksums.has(record.name) &&
        record.checksum !== checksums.get(record.name),
    )
    .map((record) => record.name);
  const firstMissing = files.findIndex((file) => !finishedNames.has(file.name));
  const outOfOrder =
    firstMissing < 0
      ? []
      : files
          .slice(firstMissing)
          .filter((file) => finishedNames.has(file.name))
          .map((file) => file.name);
  return {
    missing,
    unexpected,
    checksumMismatches,
    unresolved,
    duplicateNames,
    outOfOrder,
    deployable:
      unexpected.length === 0 &&
      checksumMismatches.length === 0 &&
      unresolved.length === 0 &&
      duplicateNames.length === 0 &&
      outOfOrder.length === 0,
  };
}

function migrationChecksum(contents) {
  return createHash('sha256').update(contents).digest('hex');
}

function loadMigrationFiles(root = ROOT) {
  const directory = path.join(root, 'prisma', 'migrations');
  return fs
    .readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .map((name) => {
      const file = path.join(directory, name, 'migration.sql');
      return {
        name,
        checksum: migrationChecksum(fs.readFileSync(file)),
      };
    });
}

function resolvedConfiguration(env = process.env, root = ROOT) {
  const file = path.join(root, '.env');
  const stored = fs.existsSync(file) ? dotenv.parse(fs.readFileSync(file)) : {};
  const value = (name) => env[name] ?? stored[name] ?? '';
  return {
    e2eUrl: value('E2E_DATABASE_URL'),
    allowReset: value('E2E_DATABASE_ALLOW_RESET') === 'true',
    reservedUrls: [
      value('MIGRATION_DATABASE_URL'),
      value('DATABASE_URL'),
      value('APPLICATION_DATABASE_URL'),
      value('DOCUMENT_WORKER_DATABASE_URL'),
    ].filter(Boolean),
  };
}

function configurationError(error) {
  const message = error instanceof Error ? error.message : '';
  if (
    message.includes('://') ||
    message.toLowerCase().includes('password') ||
    message.toLowerCase().includes('credential')
  ) {
    return 'E2E database command failed.';
  }
  return message || 'E2E database command failed.';
}

async function readMigrationHistory(databaseUrl) {
  const client = new Client({ connectionString: databaseUrl });
  try {
    await client.connect();
    await client.query('SET default_transaction_read_only = on');
    const table = await client.query(
      "SELECT pg_catalog.to_regclass('public._prisma_migrations') AS table_name",
    );
    if (!table.rows[0]?.table_name) return [];
    const result = await client.query(
      `SELECT migration_name AS name,
              coalesce(checksum, '') AS checksum,
              finished_at IS NOT NULL AS finished,
              rolled_back_at IS NOT NULL AS "rolledBack"
       FROM public._prisma_migrations
       ORDER BY started_at, migration_name`,
    );
    return result.rows.map((row) => ({
      name: row.name,
      checksum: row.checksum,
      finished: row.finished === true,
      rolledBack: row.rolledBack === true,
    }));
  } finally {
    await client.end();
  }
}

/** Read-only server identity, independent of DNS names, ports, credentials and proxies. */
async function databaseIdentity(databaseUrl) {
  const client = new Client({
    connectionString: databaseUrl,
    connectionTimeoutMillis: 5000,
  });
  try {
    await client.connect();
    await client.query('SET default_transaction_read_only = on');
    const result = await client.query(
      'SELECT pg_catalog.current_database() AS database, (pg_catalog.pg_control_system()).system_identifier::text AS cluster',
    );
    return result.rows[0];
  } finally {
    await client.end();
  }
}

const ISOLATION_FILE = path.join(
  ROOT,
  '.local-runtime',
  'e2e-database-isolation.json',
);

function readIsolationBinding(file = ISOLATION_FILE) {
  try {
    const binding = JSON.parse(fs.readFileSync(file, 'utf8'));
    assertIsolationBinding(binding);
    return binding;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error(
      'Invalid E2E isolation binding; verify live identities and bind again.',
      { cause: error },
    );
  }
}

function assertIsolationBinding(binding) {
  const cluster = (value) => typeof value === 'string' && /^\d+$/.test(value);
  if (
    !binding ||
    binding.version !== 1 ||
    !binding.target ||
    !cluster(binding.target.cluster) ||
    typeof binding.target.database !== 'string' ||
    binding.target.database.toLowerCase() !== E2E_DATABASE_NAME ||
    !Array.isArray(binding.reserved)
  )
    throw new Error('Invalid E2E isolation binding.');
  const keys = new Set();
  for (const endpoint of binding.reserved) {
    const key = `${endpoint.host}:${endpoint.port}`;
    if (
      typeof endpoint.host !== 'string' ||
      !endpoint.host ||
      !/^\d+$/.test(endpoint.port) ||
      Number(endpoint.port) < 1 ||
      Number(endpoint.port) > 65535 ||
      !cluster(endpoint.cluster) ||
      endpoint.cluster === binding.target.cluster ||
      keys.has(key)
    )
      throw new Error('Invalid E2E isolation binding.');
    keys.add(key);
  }
}

function boundReservedCluster(binding, target, endpoint) {
  if (!binding) return null;
  assertIsolationBinding(binding);
  if (
    binding.target.database !== target.database ||
    binding.target.cluster !== target.cluster
  )
    throw new Error(
      'E2E target identity changed; refusing the stored isolation binding.',
    );
  return (
    binding.reserved.find(
      (entry) => entry.host === endpoint.host && entry.port === endpoint.port,
    )?.cluster ?? null
  );
}

function isUnavailableTransport(error) {
  if (!error?.code && error?.message === 'timeout expired') return true;
  return [
    'ECONNREFUSED',
    'ETIMEDOUT',
    'ENETUNREACH',
    'EHOSTUNREACH',
    'ENOTFOUND',
    'EAI_AGAIN',
    'ECONNRESET',
    '57P03',
  ].includes(error?.code);
}

async function inspectIsolation(databaseUrl, reservedUrls, binding) {
  assertDedicatedE2EDatabase(databaseUrl, reservedUrls);
  const target = await databaseIdentity(databaseUrl);
  if (target.database !== databaseEndpoint(databaseUrl).database)
    throw new Error('E2E connected database identity mismatch.');
  if (binding)
    boundReservedCluster(binding, target, databaseEndpoint(databaseUrl));
  const checked = new Set(),
    observed = [];
  for (const url of reservedUrls) {
    if (!url) continue;
    const endpoint = databaseEndpoint(url);
    if (endpoint.database.toLowerCase() === E2E_DATABASE_NAME) continue;
    const key = `${endpoint.host}:${endpoint.port}`;
    if (checked.has(key)) continue;
    checked.add(key);
    const pinned = boundReservedCluster(binding, target, endpoint);
    let reserved;
    try {
      reserved = await databaseIdentity(url);
    } catch (error) {
      // Only a previously verified, disjoint identity permits transport downtime.
      // Authentication, privilege, SQL and unknown failures always remain fatal.
      if (!pinned || !isUnavailableTransport(error)) throw error;
      observed.push({
        host: endpoint.host,
        port: endpoint.port,
        cluster: pinned,
      });
      continue;
    }
    if (target.cluster === reserved.cluster)
      throw new Error(
        'E2E database must use a different PostgreSQL cluster from development and migration databases.',
      );
    if (pinned && pinned !== reserved.cluster)
      throw new Error(
        'Reserved cluster identity changed; rebind isolation before continuing.',
      );
    observed.push({
      host: endpoint.host,
      port: endpoint.port,
      cluster: reserved.cluster,
    });
  }
  return { target, reserved: observed };
}

async function verifyE2EDatabase(
  databaseUrl,
  reservedUrls = [],
  binding = readIsolationBinding(),
) {
  return (await inspectIsolation(databaseUrl, reservedUrls, binding)).target;
}

async function bindE2EDatabase(
  databaseUrl,
  reservedUrls = [],
  file = ISOLATION_FILE,
  replace = false,
) {
  // Never create/refresh trust from a failed probe or from an older binding.
  const identities = await inspectIsolation(databaseUrl, reservedUrls, null);
  const binding = {
    version: 1,
    verifiedAt: new Date().toISOString(),
    ...identities,
  };
  assertIsolationBinding(binding);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file)) {
    if (!replace)
      throw new Error(
        'Isolation binding already exists; use bind --replace after reviewing topology changes.',
      );
    fs.copyFileSync(
      file,
      file + '.' + Date.now() + '.previous',
      fs.constants.COPYFILE_EXCL,
    );
  }
  fs.writeFileSync(file, JSON.stringify(binding, null, 2) + '\n', {
    flag: replace ? 'w' : 'wx',
    mode: 0o600,
  });
  return binding;
}

function reportHistory(endpoint, history) {
  const aligned = history.deployable && history.missing.length === 0;
  console.log(`e2e-database host=${endpoint.host}`);
  console.log(`e2e-database port=${endpoint.port}`);
  console.log(`e2e-database database=${endpoint.database}`);
  console.log(`finished-gap=${history.missing.length}`);
  console.log(`unexpected=${history.unexpected.length}`);
  console.log(`checksum-mismatches=${history.checksumMismatches.length}`);
  console.log(`unresolved=${history.unresolved.length}`);
  console.log(`duplicate-names=${history.duplicateNames.length}`);
  console.log(`out-of-order=${history.outOfOrder.length}`);
  console.log(`deployable=${history.deployable}`);
  console.log(`aligned=${aligned}`);
  for (const [label, names] of [
    ['not-applied', history.missing],
    ['unexpected', history.unexpected],
    ['checksum-mismatch', history.checksumMismatches],
    ['unresolved', history.unresolved],
    ['duplicate', history.duplicateNames],
    ['out-of-order', history.outOfOrder],
  ]) {
    for (const name of names) console.log(`${label} ${name}`);
  }
}

async function inspectE2EDatabase(command) {
  const configuration = resolvedConfiguration();
  if (!configuration.e2eUrl) {
    throw new Error('E2E_DATABASE_URL is required.');
  }
  assertDedicatedE2EDatabase(configuration.e2eUrl, configuration.reservedUrls);
  if (command === 'deploy' && !configuration.allowReset) {
    throw new Error(
      'E2E_DATABASE_ALLOW_RESET=true is required before E2E migration deploy.',
    );
  }
  const endpoint = databaseEndpoint(configuration.e2eUrl);
  if (
    (new URL(configuration.e2eUrl).searchParams.get('schema') ?? 'public') !==
    'public'
  )
    throw new Error('E2E migration commands require the public schema.');
  await verifyE2EDatabase(configuration.e2eUrl, configuration.reservedUrls);
  const history = classifyMigrationHistory(
    await readMigrationHistory(configuration.e2eUrl),
    loadMigrationFiles(),
  );
  reportHistory(endpoint, history);
  if (!history.deployable) {
    console.error(
      'E2E migration history is divergent. No schema changes were applied.',
    );
    return 2;
  }
  if (command === 'status') return 0;
  const prisma = path.join(ROOT, 'node_modules', 'prisma', 'build', 'index.js');
  const child = spawnSync(process.execPath, [prisma, 'migrate', 'deploy'], {
    cwd: ROOT,
    env: {
      ...process.env,
      DATABASE_URL: configuration.e2eUrl,
      MIGRATION_DATABASE_URL: configuration.e2eUrl,
    },
    stdio: 'inherit',
    windowsHide: true,
  });
  return child.status ?? 1;
}

async function main(argv = process.argv.slice(2)) {
  const command = argv[0];
  if (command === 'bind') {
    if (argv.slice(1).some((arg) => arg !== '--replace'))
      throw new Error('Usage: bind [--replace]');
    const configuration = resolvedConfiguration();
    if (!configuration.e2eUrl) throw new Error('E2E_DATABASE_URL is required.');
    await bindE2EDatabase(
      configuration.e2eUrl,
      configuration.reservedUrls,
      ISOLATION_FILE,
      argv.includes('--replace'),
    );
    console.log(
      'E2E isolation identities bound from successful read-only probes.',
    );
    return 0;
  }
  if (command !== 'status' && command !== 'deploy') {
    throw new Error(
      'Usage: node scripts/e2e-database.cjs <status|deploy|bind>',
    );
  }
  return inspectE2EDatabase(command);
}

if (require.main === module) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(configurationError(error));
      process.exitCode = 1;
    });
}

module.exports = {
  assertDedicatedE2EDatabase,
  classifyMigrationHistory,
  databaseEndpoint,
  loadMigrationFiles,
  migrationChecksum,
  resolvedConfiguration,
  verifyE2EDatabase,
  readMigrationHistory,
  readIsolationBinding,
  bindE2EDatabase,
  boundReservedCluster,
  isUnavailableTransport,
};
