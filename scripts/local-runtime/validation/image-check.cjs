const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const permanentScriptHashes = {};
assert.equal(process.getuid(), 1001, 'Production consumer runs as nestjs');
for (const name of [
  'config.cjs',
  'database.cjs',
  'provision.cjs',
  'readiness.cjs',
  'ready-client.cjs',
  'worker.cjs',
]) {
  assert(fs.existsSync('/app/scripts/local-runtime/' + name));
  permanentScriptHashes[name] = createHash('sha256')
    .update(fs.readFileSync('/app/scripts/local-runtime/' + name))
    .digest('hex');
}
assert.deepEqual(
  fs.readdirSync('/app/scripts/local-runtime').sort(),
  Object.keys(permanentScriptHashes).sort(),
);
for (const name of [
  '.env',
  '.local-runtime',
  '.tmp',
  '.temp',
  'test',
  'node_modules/prisma',
  'scripts/local-runtime/validation',
]) {
  assert(
    !fs.existsSync('/app/' + name),
    'Unexpected development artifact: ' + name,
  );
}
for (const name of [
  '@aws-sdk/client-s3',
  '@aws-sdk/client-sqs',
  '@prisma/adapter-pg',
  'pg',
])
  require.resolve(name);
assert(
  fs.existsSync(
    '/app/dist/application-documents/worker/document-worker-privileges.sql',
  ),
);
console.log(
  JSON.stringify({
    nonrootProductionUser: true,
    requiredRuntimeDependencies: true,
    permanentScriptsIncluded: true,
    permanentScriptHashes,
    prismaCLIExcluded: true,
    generatedSecretsAndTestArtifactsExcluded: true,
  }),
);
