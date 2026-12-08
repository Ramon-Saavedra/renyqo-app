const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const c = require('./context.cjs');
const { assertVolumeAvailable } = require('../volume-guard.cjs');
const project = c.config.LOCAL_PROJECT;
const donor = `${project}-donor`;
let stage = 'allocate';
async function setup() {
  const resume = process.argv[3] === '--resume-donor';
  if (!resume) {
    const existing = c.docker(['ps', '-aq', '--filter', `name=${project}`]);
    assert.equal(existing, '', 'Fresh validation names required');
    for (const name of [
      c.config.LOCAL_DB_VOLUME,
      c.config.LOCAL_STORAGE_VOLUME,
    ]) {
      c.docker(
        c
          .labelled(['volume', 'create'])
          .concat(['--label', 'io.renyqo.data=disposable-test-data', name]),
      );
    }
    const env = `POSTGRES_USER=${c.config.LOCAL_DB_USER}\nPOSTGRES_PASSWORD=${c.config.LOCAL_DB_PASSWORD}\nPOSTGRES_DB=${c.config.LOCAL_DB_NAME}\n`;
    c.fs.writeFileSync(c.path.join(c.directory, 'donor.env'), env, {
      mode: 0o600,
    });
    c.docker(
      c
        .labelled(['run', '-d', '--name', donor])
        .concat([
          '--network',
          'none',
          '--label',
          'com.docker.compose.project=foreign-validation-donor',
          '--label',
          'com.docker.compose.service=db',
          '--env-file',
          c.path.join(c.directory, 'donor.env'),
          '--mount',
          `type=volume,source=${c.config.LOCAL_DB_VOLUME},target=/var/lib/postgresql/data`,
          'postgres:16-alpine',
        ]),
    );
  }
  const [owner] = JSON.parse(c.docker(['inspect', donor]));
  assert.equal(owner.Config.Labels['io.renyqo.run'], project);
  assert.equal(owner.Mounts[0].Name, c.config.LOCAL_DB_VOLUME);
  c.save('setup-resources', {
    donor: owner.Id,
    volumes: [c.config.LOCAL_DB_VOLUME, c.config.LOCAL_STORAGE_VOLUME],
  });
  stage = 'donor-readiness';
  const deadline = Date.now() + 45000;
  for (;;) {
    try {
      c.docker([
        'exec',
        donor,
        'pg_isready',
        '-h',
        '127.0.0.1',
        '-U',
        'renyqo',
        '-d',
        'renyqo_e2e',
      ]);
      break;
    } catch {
      if (Date.now() > deadline)
        throw new Error('Donor PostgreSQL did not become ready');
      await delay(500);
    }
  }
  stage = 'synthetic-data';
  c.docker([
    'exec',
    donor,
    'psql',
    '-X',
    '-v',
    'ON_ERROR_STOP=1',
    '-U',
    'renyqo',
    '-d',
    'postgres',
    '-c',
    'CREATE DATABASE renyqo_volume_probe',
  ]);
  c.docker([
    'exec',
    donor,
    'psql',
    '-X',
    '-v',
    'ON_ERROR_STOP=1',
    '-U',
    'renyqo',
    '-d',
    'renyqo_volume_probe',
    '-c',
    "CREATE TABLE sentinel(value text NOT NULL); INSERT INTO sentinel VALUES ('retained-synthetic-data')",
  ]);
  assert.throws(
    () => assertVolumeAvailable(c.config.LOCAL_DB_VOLUME, project),
    /DATABASE_VOLUME_ALREADY_IN_USE/,
  );
  stage = 'occupied-volume-cli';
  const { spawnSync } = require('node:child_process');
  const attempted = spawnSync(
    process.execPath,
    ['scripts/local-runtime/cli.cjs', 'up', c.profile],
    { cwd: c.root, encoding: 'utf8' },
  );
  assert.equal(attempted.status, 1);
  assert(attempted.stderr.includes('DATABASE_VOLUME_ALREADY_IN_USE'));
  assert.equal(c.docker(['ps', '-aq', '--filter', `name=${project}-db-1`]), '');
  c.docker(['stop', donor]);
  stage = 'safe-adoption';
  assertVolumeAvailable(c.config.LOCAL_DB_VOLUME, project);
  c.compose(
    'up',
    '-d',
    '--wait',
    '--wait-timeout',
    '90',
    'db',
    'moto',
    'storage',
  );
  const before = c.docker([
    'inspect',
    '--format',
    '{{.Id}}',
    `${project}-db-1`,
  ]);
  assert.equal(
    c.docker([
      'exec',
      `${project}-db-1`,
      'psql',
      '-X',
      '-U',
      'renyqo',
      '-d',
      'renyqo_volume_probe',
      '-Atc',
      'SELECT value FROM sentinel',
    ]),
    'retained-synthetic-data',
  );
  assertVolumeAvailable(c.config.LOCAL_DB_VOLUME, project);
  c.compose('up', '-d', '--wait', 'db');
  assert.equal(
    c.docker(['inspect', '--format', '{{.Id}}', `${project}-db-1`]),
    before,
  );
  c.save('volume-guard-results', {
    occupiedRefusedBeforeSecondProcess: true,
    stoppedVolumeAdopted: true,
    syntheticDataPreserved: true,
    repeatedStartupSameDatabase: true,
    concurrencyGuarantee: false,
  });
  c.compose('up', '-d', '--no-deps', 'migration');
  console.log(
    'Volume guard and safe adoption: PASS. Fresh application database ready for real Prisma deployment.',
  );
}
void setup().catch((error) => {
  console.error(
    JSON.stringify({
      signal: 'VALIDATION_SETUP_FAILED',
      stage,
      code: error.code || error.name,
    }),
  );
  if (error.stderr)
    c.fs.writeFileSync(
      c.path.join(c.directory, 'setup-error.log'),
      error.stderr,
    );
  process.exitCode = 1;
});
