const assert = require('node:assert/strict');
const c = require('./context.cjs');
function command(...args) {
  return c.compose('exec', '-T', 'migration', ...args);
}
function validate() {
  const deploy = command('npx', '--no-install', 'prisma', 'migrate', 'deploy');
  c.fs.writeFileSync(c.path.join(c.directory, 'prisma-deploy.log'), deploy);
  const status = command('npx', '--no-install', 'prisma', 'migrate', 'status');
  c.fs.writeFileSync(c.path.join(c.directory, 'prisma-status.log'), status);
  const drift = command(
    'npx',
    '--no-install',
    'prisma',
    'migrate',
    'diff',
    '--from-config-datasource',
    '--to-schema',
    'prisma/schema.prisma',
    '--exit-code',
  );
  c.fs.writeFileSync(c.path.join(c.directory, 'prisma-drift.log'), drift);
  for (const script of [
    'provision-application-runtime.cjs',
    'provision-document-worker.cjs',
  ])
    command('node', `scripts/${script}`);
  const counts = c.compose(
    'exec',
    '-T',
    'db',
    'psql',
    '-X',
    '-U',
    'renyqo',
    '-d',
    'renyqo_e2e',
    '-Atc',
    'SELECT count(*) FILTER(WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL),count(*) FILTER(WHERE finished_at IS NULL AND rolled_back_at IS NULL) FROM _prisma_migrations',
  );
  assert.equal(counts, '104|0');
  c.save('prisma-results', {
    realPrismaDeployment: true,
    applied: 104,
    failed: 0,
    noPendingMigrations: true,
    modelDrift: false,
    officialRoleProvisioningPassed: true,
  });
  console.log(
    'Real Prisma deployment, status, model drift and role provisioning: PASS (104 migrations).',
  );
}
try {
  validate();
} catch (error) {
  if (error.stdout || error.stderr)
    c.fs.writeFileSync(
      c.path.join(c.directory, 'prisma-error.log'),
      String(error.stdout || '') + String(error.stderr || ''),
    );
  console.error(
    JSON.stringify({
      signal: 'PRISMA_VALIDATION_FAILED',
      code: error.status ?? error.code ?? error.name,
    }),
  );
  process.exitCode = 1;
}
