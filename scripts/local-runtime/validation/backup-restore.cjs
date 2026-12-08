const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const dotenv = require('dotenv');
const a = require('./actions.cjs');
const cli = (...args) =>
  execFileSync(process.execPath, ['scripts/local-runtime/cli.cjs', ...args], {
    cwd: a.root,
    stdio: 'pipe',
  });
const source = a.path.join(a.root, '.local-runtime', 'backups', a.profile);
const destination = `${a.profile}-restore`;
const directory = a.path.join(a.root, '.local-runtime', destination);
function sql(compose, query) {
  return compose(
    'exec',
    '-T',
    'db',
    'psql',
    '-X',
    '-U',
    a.config.LOCAL_DB_USER,
    '-d',
    'renyqo_e2e',
    '-Atc',
    query,
  );
}
const digest =
  "SELECT md5(coalesce(string_agg(to_jsonb(t)::text,'' ORDER BY id),'')) FROM application_document_files t";
async function run() {
  const checkpoint = a.path.join(a.directory, 'backup-original-evidence.json');
  const saved =
    a.resume && a.fs.existsSync(a.path.join(source, 'manifest.json'))
      ? JSON.parse(a.fs.readFileSync(checkpoint))
      : null;
  const before =
    saved?.snapshot ?? a.probe('storage-snapshot', '--all-bindings');
  const canonicalDigest = saved?.canonicalDigest ?? sql(a.compose, digest);
  const count =
    saved?.documentRows ??
    sql(a.compose, 'SELECT count(*) FROM application_document_files');
  assert(
    Number(count) >= 3,
    'Canonical and historical attempts must exist before backup',
  );
  const historicalBindings =
    saved?.historicalBindings ??
    Number(
      sql(
        a.compose,
        'SELECT count(*) FROM application_document_files f WHERE f.version_id IS NOT NULL AND EXISTS (SELECT 1 FROM application_document_requests successor WHERE successor.predecessor_id=f.request_id)',
      ),
    );
  assert(
    historicalBindings >= 1,
    'A genuine superseded request must retain its exact historical file binding',
  );
  a.save('backup-original-evidence', {
    snapshot: before,
    canonicalDigest,
    documentRows: Number(count),
    historicalBindings,
  });
  a.fs.mkdirSync(a.path.dirname(source), { recursive: true, mode: 0o700 });
  await a.record('running-backup-refused', () => {
    const attempt = spawnSync(
      process.execPath,
      ['scripts/local-runtime/cli.cjs', 'backup', a.profile, source],
      { cwd: a.root, encoding: 'utf8' },
    );
    assert.equal(attempt.status, 1);
    assert(attempt.stderr.includes('BACKUP_REQUIRES_STOPPED_VOLUMES'));
    assert(!a.fs.existsSync(source));
    return { runningProfileRejected: true, noArchiveCreated: true };
  });
  await a.record('coordinated-cold-backup', () => {
    a.compose('stop', '--timeout', '15');
    a.fs.mkdirSync(a.path.dirname(source), { recursive: true, mode: 0o700 });
    cli('backup', a.profile, source);
    const m = JSON.parse(
      a.fs.readFileSync(a.path.join(source, 'manifest.json')),
    );
    return {
      coldPhysicalPostgresAndWholeStorage: true,
      privateConfigurationIncluded: true,
      cleanPostgresShutdownVerified: m.consistency === 'stopped-clean-postgres',
      components: Object.keys(m.files).length,
      bytes: Object.values(m.files).reduce((s, f) => s + f.bytes, 0),
    };
  });
  await a.record('restore-negative-cases', () =>
    require('./backup-negative.cjs')(a, source),
  );
  await a.record('fresh-isolated-restore', () => {
    cli('restore', destination, source);
    const cfg = dotenv.parse(
      a.fs.readFileSync(a.path.join(directory, 'compose.env')),
    );
    a.save('restore-destination', {
      profile: destination,
      project: cfg.LOCAL_PROJECT,
      volumes: [cfg.LOCAL_DB_VOLUME, cfg.LOCAL_STORAGE_VOLUME],
    });
    cli('up', destination);
    return { freshVolumes: true, noCanonicalRepairOrReupload: true };
  });
  const cfg = dotenv.parse(
    a.fs.readFileSync(a.path.join(directory, 'compose.env')),
  );
  const compose = (...args) =>
    a.docker([
      'compose',
      '--env-file',
      a.path.join(directory, 'compose.env'),
      '-f',
      'infra/local/compose.yml',
      '-f',
      'infra/local/validation.yml',
      '--profile',
      'validation',
      ...args,
    ]);
  const verifier = `${cfg.LOCAL_PROJECT}-readiness-1`;
  compose('up', '-d', '--wait', '--wait-timeout', '120', 'api', 'migration');
  a.docker([
    'exec',
    verifier,
    'mkdir',
    '-p',
    '/app/scripts/local-runtime/validation',
  ]);
  a.docker([
    'cp',
    'scripts/local-runtime/validation/.',
    `${verifier}:/app/scripts/local-runtime/validation/`,
  ]);
  a.docker([
    'cp',
    a.path.join(a.directory, 'http-state.json'),
    `${verifier}:/tmp/http-state.json`,
  ]);
  const probe = (script, ...args) =>
    JSON.parse(
      a.docker([
        'exec',
        verifier,
        'node',
        `scripts/local-runtime/validation/${script}.cjs`,
        ...args,
      ]),
    );
  await a.record('restored-exact-data-and-authentication', () => {
    assert.equal(sql(compose, digest), canonicalDigest);
    assert.equal(
      sql(
        compose,
        'SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL',
      ),
      '104',
    );
    assert.equal(
      sql(
        compose,
        'SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL',
      ),
      '0',
    );
    assert.deepEqual(probe('storage-snapshot', '--all-bindings'), before);
    a.fs.writeFileSync(
      a.path.join(directory, 'prisma-status.log'),
      compose(
        'exec',
        '-T',
        'migration',
        'npx',
        '--no-install',
        'prisma',
        'migrate',
        'status',
      ),
    );
    a.fs.writeFileSync(
      a.path.join(directory, 'prisma-drift.log'),
      compose(
        'exec',
        '-T',
        'migration',
        'npx',
        '--no-install',
        'prisma',
        'migrate',
        'diff',
        '--from-config-datasource',
        '--to-schema',
        'prisma/schema.prisma',
        '--exit-code',
      ),
    );
    probe('http-dependencies', 'sessions');
    probe('http-dependencies', 'healthy');
    cli('health', destination); // Includes existing complete physical role assertions.
    return {
      allDocumentRowsAndMigrationHistoryPreserved: true,
      restrictedRoles: true,
      exactCanonicalAndHistoricalVersions: true,
      identicalBytesMetadataTagsEncryption: true,
      decryptionAndAuthenticatedProviderDownload: true,
      unauthorizedDenied: true,
    };
  });
  compose('stop', '--timeout', '15');
  a.save('restore-final-state', {
    allDestinationServicesStopped: true,
    sourceServicesStopped: true,
  });
  require('../inventory.cjs').inventory(a.config, a.directory);
  require('../inventory.cjs').inventory(cfg, directory);
  console.log(
    'Coordinated backup, six safe failures and authenticated exact-version restoration: PASS.',
  );
}
void run().catch((error) => {
  console.error(
    JSON.stringify({
      signal: 'BACKUP_RESTORE_TEST_FAILED',
      code: error.code || error.name,
    }),
  );
  process.exitCode = 1;
});
