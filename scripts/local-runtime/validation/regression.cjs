const c = require('./context.cjs');
const { spawnSync } = require('node:child_process');
const dotenv = require('dotenv');
const assert = require('node:assert/strict');
const env = dotenv.parse(
  c.fs.readFileSync(c.path.join(c.directory, 'verifier.env')),
);
const testEnv = {
  NODE_ENV: 'test',
  DATABASE_URL: env.MIGRATION_DATABASE_URL,
  E2E_DATABASE_URL: env.MIGRATION_DATABASE_URL,
  E2E_DATABASE_ALLOW_RESET: 'true',
  SESSION_SECRET: 'isolated-regression-session-secret-at-least-32-characters',
  FRONTEND_URL: 'http://localhost:3001',
  PORT: '3000',
  AWS_REGION: 'eu-central-1',
  SES_FROM_EMAIL: 'local@example.invalid',
  CLOUDINARY_FOLDER: 'local-validation',
  CLOUDINARY_CLOUD_NAME: 'isolated-regression',
  CLOUDINARY_API_KEY: 'local-disabled',
  CLOUDINARY_API_SECRET: 'local-disabled',
  AWS_ACCESS_KEY_ID: 'isolated-no-aws',
  AWS_SECRET_ACCESS_KEY: 'isolated-no-aws',
  AWS_EC2_METADATA_DISABLED: 'true',
  AWS_ENDPOINT_URL: 'http://127.0.0.1:9',
};
assert.equal(new URL(testEnv.DATABASE_URL).pathname, '/renyqo_e2e');
const resultDirectory = c.path.join(c.directory, 'regression');
const retryShard = process.argv
  .find((arg) => /^--retry-shard=[12]$/.test(arg))
  ?.slice(-1);
const resume = process.argv.includes('--resume') || Boolean(retryShard);
if (!resume) c.fs.mkdirSync(resultDirectory, { mode: 0o700 });
else {
  const attempt = 'attempt-' + Date.now() + '-';
  for (const file of [
    'e2e.log',
    'commands.json',
    'e2e-discovery.json',
    'e2e-results.json',
    ...(retryShard
      ? [`e2e-results-${retryShard}.json`]
      : ['e2e-results-1.json', 'e2e-results-2.json']),
  ]) {
    const original = c.path.join(resultDirectory, file);
    if (c.fs.existsSync(original))
      c.fs.renameSync(original, c.path.join(resultDirectory, attempt + file));
  }
  c.fs.renameSync(
    c.path.join(c.directory, 'regression-execution.json'),
    c.path.join(c.directory, attempt + 'regression-execution.json'),
  );
  const verified = c.path.join(c.directory, 'regression-final.json');
  if (c.fs.existsSync(verified))
    c.fs.renameSync(
      verified,
      c.path.join(c.directory, attempt + 'regression-final.json'),
    );
}
const envPath = c.path.join(c.directory, 'regression.env');
if (!resume)
  c.fs.writeFileSync(
    envPath,
    Object.entries(testEnv)
      .map(([k, v]) => `${k}=${v}`)
      .join('\n'),
    { mode: 0o600, flag: 'wx' },
  );
const name = `${c.config.LOCAL_PROJECT}-regression`;
const args = c
  .labelled(['create', '--name', name])
  .concat([
    '--network',
    `${c.config.LOCAL_PROJECT}_runtime`,
    '--env-file',
    envPath,
  ]);
for (const file of [
  'src',
  'test',
  'scripts',
  'tsconfig.json',
  'tsconfig.spec.json',
  'tsconfig.build.json',
  'package.json',
]) {
  args.push(
    '--mount',
    `type=bind,source=${c.path.join(c.root, file)},target=/app/${file},readonly`,
  );
}
args.push(
  '--mount',
  `type=bind,source=${resultDirectory},target=/results`,
  '--entrypoint',
  'node',
  c.config.LOCAL_MIGRATION_IMAGE,
  'scripts/local-runtime/validation/regression-worker.cjs',
);
const id = resume
  ? JSON.parse(c.docker(['inspect', name]))[0].Id
  : c.docker(args);
const [existing] = JSON.parse(c.docker(['inspect', id]));
assert.equal(existing.Config.Labels['io.renyqo.run'], c.config.LOCAL_PROJECT);
assert.equal(
  existing.State.Status,
  'created' === existing.State.Status ? 'created' : 'exited',
);
c.save('regression-container', {
  id,
  name,
  command: ['node', 'scripts/local-runtime/validation/regression-worker.cjs'],
});
const log = c.fs.openSync(c.path.join(resultDirectory, 'e2e.log'), 'wx', 0o600);
const started = Date.now();
c.docker(['start', id]);
c.docker([
  'exec',
  '--user',
  'root',
  id,
  'sh',
  '-c',
  'mkdir -p /app/.tmp/validation && chown 1001:1001 /app/.tmp /app/.tmp/validation && chmod 700 /app/.tmp /app/.tmp/validation',
]);
try {
  c.docker(['exec', id, 'openssl', 'version']);
} catch {
  c.docker(['network', 'connect', `${c.config.LOCAL_PROJECT}_host-access`, id]);
  try {
    c.docker([
      'exec',
      '--user',
      'root',
      id,
      'apk',
      'add',
      '--no-cache',
      'openssl',
    ]);
  } finally {
    c.docker([
      'network',
      'disconnect',
      `${c.config.LOCAL_PROJECT}_host-access`,
      id,
    ]);
  }
}
const child = spawnSync(
  'docker',
  [
    'exec',
    id,
    'node',
    'scripts/local-runtime/validation/regression-worker.cjs',
    '--run',
    ...(retryShard ? [`--shard=${retryShard}`] : []),
  ],
  {
    cwd: c.root,
    stdio: ['ignore', log, log],
    windowsHide: true,
  },
);
c.fs.closeSync(log);
const status = child.status ?? 1;
c.docker(['stop', '--timeout', '15', id]);
c.save('regression-execution', {
  container: id,
  exitCode: status,
  attachExitCode: child.status,
  elapsedMs: Date.now() - started,
  shardsRun: retryShard ? [Number(retryShard)] : [1, 2],
});
console.log(
  JSON.stringify({ fullBackendE2EExitCode: status, results: resultDirectory }),
);
process.exitCode = status;
if (status === 0) require('./verify-regression.cjs')(c);
