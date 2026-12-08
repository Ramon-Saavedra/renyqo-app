const c = require('./context.cjs');
const dotenv = require('dotenv');
const env = (name) =>
  dotenv.parse(c.fs.readFileSync(c.path.join(c.directory, name + '.env')));
const verifier = env('verifier'),
  api = env('api'),
  storage = env('storage');
const secrets = [
  verifier.AWS_SECRET_ACCESS_KEY,
  new URL(verifier.MIGRATION_DATABASE_URL).password,
  new URL(verifier.DATABASE_URL).password,
  new URL(verifier.DOCUMENT_WORKER_DATABASE_URL).password,
  api.SESSION_SECRET,
  storage.WEED_S3_SSE_KEK,
].filter((value) => value && value.length >= 24);
const outputs = [];
for (const service of [
  'api',
  'worker',
  'readiness',
  'storage',
  'moto',
  'db',
  'migration',
]) {
  const { spawnSync } = require('node:child_process');
  const result = spawnSync(
    'docker',
    ['logs', `${c.config.LOCAL_PROJECT}-${service}-1`],
    { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
  );
  if (result.status !== 0) throw new Error('Cannot inspect task service logs');
  const text = result.stdout + result.stderr;
  const exposed = secrets.some((secret) => text.includes(secret));
  if (exposed || text.includes('% Synthetic runtime document'))
    throw new Error('Sensitive test data appeared in logs');
  outputs.push({
    service,
    checkedBytes: Buffer.byteLength(text),
    generatedSecretsExposed: false,
    documentBytesExposed: false,
  });
}
c.save('log-safety-results', outputs);
console.log(
  'Generated database/AWS/session/encryption secrets and document bytes absent from all seven service logs: PASS',
);
