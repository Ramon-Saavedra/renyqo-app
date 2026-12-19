const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { randomBytes, createHash } = require('node:crypto');
const { writeEnv } = require('../local-runtime/env-file.cjs');
const { storageConfig } = require('../local-runtime/storage-config.cjs');
const { networkOverlay } = require('./network-subnet.cjs');
const root = path.resolve(__dirname, '../..');
const posix = (p) => p.replaceAll('\\', '/');
function snapshot(repo, revision, target) {
  if (!/^[a-f0-9]{40}$/.test(revision))
    throw new Error('IMMUTABLE_SOURCE_REQUIRED');
  const resolved = execFileSync(
    'git',
    ['-C', repo, 'rev-parse', `${revision}^{commit}`],
    { encoding: 'utf8' },
  ).trim();
  if (resolved !== revision) throw new Error('SOURCE_REVISION_MISMATCH');
  fs.mkdirSync(target, { recursive: true });
  const archive = `${target}.tar`;
  fs.writeFileSync(
    archive,
    execFileSync('git', ['-C', repo, 'archive', revision], {
      maxBuffer: 64 * 1024 * 1024,
    }),
  );
  execFileSync('tar', ['-xf', archive, '-C', target]);
  if (fs.existsSync(path.join(target, '.env')))
    throw new Error('ROOT_ENV_REFUSED');
}
function treeHash(directory) {
  const hash = createHash('sha256');
  function walk(dir) {
    for (const e of fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))) {
      const file = path.join(dir, e.name);
      if (e.isDirectory()) walk(file);
      else {
        hash.update(posix(path.relative(directory, file)));
        hash.update(fs.readFileSync(file));
      }
    }
  }
  walk(directory);
  return hash.digest('hex');
}
function prepare(
  id,
  backend,
  frontend,
  frontendRepo,
  suite = 'infrastructure',
  backendOverlay,
  networkSubnet,
) {
  const network = networkOverlay(networkSubnet);
  if (backendOverlay && backendOverlay !== 'working-tree')
    throw new Error('INVALID_BACKEND_OVERLAY');
  require('../../test/cross-stack/suites.cjs').suite(suite);
  if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(id)) throw new Error('INVALID_RUN_ID');
  const directory = path.join(root, '.tmp/cross-stack', id);
  fs.mkdirSync(directory, { recursive: false });
  const privateDir = path.join(directory, 'private');
  for (const dir of ['certs', 'fixture', 'checks', 'logs', 'browser'])
    fs.mkdirSync(path.join(privateDir, dir), { recursive: true, mode: 0o700 });
  const evidence = path.join(directory, 'evidence');
  fs.mkdirSync(evidence);
  snapshot(root, backend, path.join(directory, 'backend'));
  const productOverlay = backendOverlay
    ? require('./source-overlay.cjs').workingTreeOverlay(
        root,
        path.join(directory, 'backend'),
      )
    : [];
  snapshot(frontendRepo, frontend, path.join(directory, 'frontend'));
  const pinnedNode =
    'node:22.24.0-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400';
  const dockerfile = fs
    .readFileSync(path.join(directory, 'backend/Dockerfile'), 'utf8')
    .replaceAll('node:22-alpine', pinnedNode);
  fs.writeFileSync(path.join(directory, 'backend/Dockerfile'), dockerfile);
  // Infrastructure is uncommitted by request; hash its exact copied inputs separately.
  fs.cpSync(
    path.join(root, 'scripts/cross-stack/container'),
    path.join(privateDir, 'checks'),
    { recursive: true },
  );
  fs.copyFileSync(
    path.join(root, 'test/cross-stack/suites.cjs'),
    path.join(privateDir, 'checks/suites.cjs'),
  );
  for (const file of [
    'gateway.cjs',
    'client-proxy.cjs',
    'compose.yml',
    'Dockerfile.frontend',
    'Dockerfile.runner',
  ])
    fs.copyFileSync(
      path.join(root, 'infra/cross-stack', file),
      path.join(privateDir, file),
    );
  fs.copyFileSync(
    path.join(root, 'infra/local/compose.yml'),
    path.join(privateDir, 'runtime.yml'),
  );
  const composePath = path.join(privateDir, 'compose.yml');
  if (network) fs.appendFileSync(composePath, network);
  require('./client-networks.cjs').injectIntoCompose(composePath, suite);
  fs.copyFileSync(
    path.join(root, 'infra/local/certificates.py'),
    path.join(privateDir, 'certificates.py'),
  );
  fs.cpSync(
    path.join(root, 'test/cross-stack'),
    path.join(directory, 'suite'),
    { recursive: true },
  );
  fs.copyFileSync(
    path.join(privateDir, 'Dockerfile.runner'),
    path.join(directory, 'suite/Dockerfile'),
  );
  fs.cpSync(
    path.join(root, 'scripts/cross-stack'),
    path.join(directory, 'verification/scripts/cross-stack'),
    { recursive: true },
  );
  fs.cpSync(
    path.join(root, 'test/cross-stack'),
    path.join(directory, 'verification/test/cross-stack'),
    { recursive: true },
  );
  const project = `renyqo-cross-${id}`;
  fs.mkdirSync(path.join(directory, 'verification/infra/cross-stack'), {
    recursive: true,
  });
  fs.copyFileSync(
    path.join(root, 'infra/cross-stack/gateway.cjs'),
    path.join(directory, 'verification/infra/cross-stack/gateway.cjs'),
  );
  fs.copyFileSync(
    path.join(root, 'infra/cross-stack/Dockerfile.runner'),
    path.join(directory, 'verification/infra/cross-stack/Dockerfile.runner'),
  );
  fs.copyFileSync(
    path.join(root, 'infra/cross-stack/client-proxy.cjs'),
    path.join(directory, 'verification/infra/cross-stack/client-proxy.cjs'),
  );
  const random = () => randomBytes(32).toString('hex');
  const adminPassword = random();
  const admin = `postgresql://renyqo:${adminPassword}@db:5432/renyqo_e2e`;
  const api = `postgresql://renyqo_api:${random()}@db:5432/renyqo_e2e`;
  const worker = `postgresql://renyqo_documents:${random()}@db:5432/renyqo_e2e`;
  const observer = `postgresql://cross_stack_observer:${random()}@db:5432/renyqo_e2e`;
  writeEnv(path.join(privateDir, 'observer.env'), {
    OBSERVER_DATABASE_URL: observer,
    CROSS_RUN: project,
    CROSS_SUITE: suite,
  });
  const aws = {
    LOCAL_RUNTIME: 'renyqo-moto',
    LOCAL_AWS_ENDPOINT: 'https://moto',
    AWS_ENDPOINT_URL: 'https://moto',
    AWS_ENDPOINT_URL_S3: 'https://s3.eu-central-1.amazonaws.com',
    AWS_ENDPOINT_URL_SQS: 'https://moto',
    AWS_REGION: 'eu-central-1',
    AWS_EC2_METADATA_DISABLED: 'true',
    NODE_EXTRA_CA_CERTS: '/local-ca.crt',
    NODE_ENV: 'production',
    DOCUMENTS_S3_BUCKET: 'renyqo-local-documents',
    DOCUMENTS_AWS_ACCOUNT_ID: '123456789012',
    DOCUMENTS_SCAN_QUEUE_URL:
      'https://sqs.eu-central-1.amazonaws.com/123456789012/renyqo-local-document-scan',
    DOCUMENTS_GUARDDUTY_PLAN_ARN:
      'arn:aws:guardduty:eu-central-1:123456789012:malware-protection-plan/local',
    ...storageConfig(privateDir),
  };
  writeEnv(path.join(privateDir, 'api.env'), {
    ...aws,
    DATABASE_URL: api,
    PORT: 3000,
    FRONTEND_URL: 'https://cross-stack.test:3443',
    SESSION_SECRET: random(),
    REALTIME_ENABLED: 'true',
    OUTBOX_DISPATCH_ENABLED: 'true',
    CLOUDINARY_CLOUD_NAME: 'local-disabled',
    CLOUDINARY_API_KEY: 'local-disabled',
    CLOUDINARY_API_SECRET: 'local-disabled',
    CLOUDINARY_FOLDER: 'local-validation',
    OPENAI_API_KEY: 'local-disabled',
    OPENAI_LISTING_MODEL: 'local-disabled',
    OPENAI_TRANSCRIPTION_MODEL: 'local-disabled',
    AI_RATE_LIMIT_WINDOW_MS: 60000,
    AI_TEXT_RATE_LIMIT: 1,
    AI_PDF_RATE_LIMIT: 1,
    AI_AUDIO_RATE_LIMIT: 1,
    SES_FROM_EMAIL: 'local@example.invalid',
  });
  writeEnv(path.join(privateDir, 'worker.env'), {
    ...aws,
    DOCUMENT_WORKER_DATABASE_URL: worker,
  });
  writeEnv(path.join(privateDir, 'verifier.env'), {
    ...aws,
    DATABASE_URL: api,
    DOCUMENT_WORKER_DATABASE_URL: worker,
  });
  writeEnv(path.join(privateDir, 'migration.env'), {
    MIGRATION_DATABASE_URL: admin,
    APPLICATION_DATABASE_URL: api,
    DOCUMENT_WORKER_DATABASE_URL: worker,
    OBSERVER_DATABASE_URL: observer,
    CROSS_RUN: project,
    CROSS_SUITE: suite,
  });
  writeEnv(path.join(privateDir, 'compose.env'), {
    LOCAL_PROJECT: project,
    LOCAL_DIRECTORY: posix(privateDir),
    LOCAL_IMAGE: `${project}:backend`,
    LOCAL_MIGRATION_IMAGE: `${project}:migration`,
    LOCAL_PURPOSE: 'cross-stack',
    LOCAL_DISPOSABLE: 'true',
    LOCAL_DB_VOLUME: `${project}-data`,
    LOCAL_STORAGE_VOLUME: `${project}-documents`,
    LOCAL_DB_USER: 'renyqo',
    LOCAL_DB_PASSWORD: adminPassword,
    LOCAL_DB_NAME: 'renyqo_e2e',
    LOCAL_MOTO_PORT: 4666,
    LOCAL_STORAGE_PORT: 4667,
    CROSS_CHECKS: posix(path.join(privateDir, 'checks')),
    CROSS_FIXTURE: posix(path.join(privateDir, 'fixture')),
    CROSS_BROWSER: posix(path.join(privateDir, 'browser')),
    CROSS_GATEWAY: posix(path.join(privateDir, 'gateway.cjs')),
    CROSS_EVIDENCE: posix(evidence),
    CROSS_FRONTEND_IMAGE: `${project}:frontend`,
    CROSS_RUNNER_IMAGE: `${project}:runner`,
    CROSS_SUITE: suite,
  });
  const executionSource =
    require('./execution-source.cjs').captureSuiteExecutionSource(
      path.join(directory, 'suite'),
      suite,
    );
  fs.writeFileSync(
    path.join(evidence, 'execution-source.json'),
    JSON.stringify(executionSource, null, 2),
  );
  {
    require('./overlay-preflight.cjs').assertWorkingTreeOverlayRecorded(
      root,
      productOverlay,
    );
    require('./overlay-preflight.cjs').assertBackendOverlayApplied(
      path.join(directory, 'backend'),
      productOverlay,
    );
  }
  const manifest = {
    id,
    project,
    directory,
    backend,
    frontend,
    suite,
    productOverlay,
    executionSource,
    networkSubnet: networkSubnet || null,
    backendSourceHash: treeHash(path.join(directory, 'backend')),
    frontendSourceHash: treeHash(path.join(directory, 'frontend')),
    infrastructureHash: treeHash(path.join(directory, 'verification')),
    configurationHash: createHash('sha256')
      .update(
        [
          'compose.yml',
          'runtime.yml',
          'gateway.cjs',
          'client-proxy.cjs',
          'certificates.py',
          'Dockerfile.frontend',
          'Dockerfile.runner',
        ]
          .map((name) => fs.readFileSync(path.join(privateDir, name)))
          .map((bytes) => createHash('sha256').update(bytes).digest('hex'))
          .join(':'),
      )
      .digest('hex'),
    suiteHash: treeHash(path.join(directory, 'suite')),
    createdAt: new Date().toISOString(),
    status: 'prepared',
    phases: [],
  };
  fs.writeFileSync(
    path.join(directory, 'manifest.json'),
    JSON.stringify(manifest, null, 2),
  );
  return manifest;
}
module.exports = { root, prepare, treeHash };
