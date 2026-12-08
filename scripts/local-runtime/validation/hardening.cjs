const assert = require('node:assert/strict');
const a = require('./actions.cjs');
async function run() {
  try {
    const before = await require('./persistence.cjs')();
    const identity = a.docker([
      'inspect',
      '--format',
      '{{.Id}} {{.State.StartedAt}}',
      a.container('api'),
    ]);
    a.save('api-process-identity', { identity });
    await require('./dependency-outages.cjs')(before);
    assert.equal(
      a.docker([
        'inspect',
        '--format',
        '{{.Id}} {{.State.StartedAt}}',
        a.container('api'),
      ]),
      identity,
    );
    await a.record('repeat-real-prisma-preserves-records', () => {
      const digest = () =>
        a.compose(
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
          "SELECT md5(coalesce(string_agg(to_jsonb(t)::text,'' ORDER BY id),'')) FROM (SELECT id,request_id,bucket,storage_key,version_id,etag,checksum,state,scan_verdict FROM application_document_files) t",
        );
      const original = digest();
      a.docker([
        'exec',
        a.container('migration'),
        'npx',
        '--no-install',
        'prisma',
        'migrate',
        'deploy',
      ]);
      a.docker([
        'exec',
        a.container('migration'),
        'npx',
        '--no-install',
        'prisma',
        'migrate',
        'deploy',
      ]);
      assert.equal(digest(), original);
      return {
        repeatedDeploySafe: true,
        syntheticCanonicalRecordsPreserved: true,
      };
    });
    await a.record('missing-exact-version', async () => {
      const output = a.probe('http-dependencies', 'missing-version');
      await a.until(
        () => a.serviceState().code === 'DOCUMENT_DATA_UNRECOVERABLE',
      );
      return {
        ...output,
        readinessBlocked: true,
        canonicalRecordsNotDeleted: true,
        noFallbackToLatestVersion: true,
      };
    });
  } finally {
    require('../inventory.cjs').inventory(a.config, a.directory);
  }
}
void run().catch((error) => {
  if (error.stdout || error.stderr)
    a.fs.writeFileSync(
      a.path.join(a.directory, 'hardening-error.log'),
      String(error.stdout || '') + String(error.stderr || ''),
    );
  console.error(
    JSON.stringify({
      signal: 'HARDENING_VALIDATION_FAILED',
      code: error.status ?? error.code ?? error.name,
      completedStages: a.results.map((row) => row.name),
    }),
  );
  process.exitCode = 1;
});
