const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const dotenv = require('dotenv');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const writeEnv = (file, values) =>
  fs.writeFileSync(
    file,
    Object.entries(values)
      .map(([key, value]) => `${key}=${JSON.stringify(String(value))}`)
      .join('\n') + '\n',
    { mode: 0o600, flag: 'wx' },
  );
const random = () => randomBytes(24).toString('hex');

function initialize(profile, isolated) {
  if (!/^[a-z0-9][a-z0-9-]{0,48}$/.test(profile))
    throw new Error('Invalid runtime profile');
  const directory = path.join(root, '.local-runtime', profile);
  fs.mkdirSync(path.join(directory, 'certs'), { recursive: true });
  if (fs.existsSync(path.join(directory, 'compose.env')))
    throw new Error(
      'Profile already initialized; refusing to overwrite credentials',
    );
  const source = isolated
    ? {}
    : dotenv.parse(fs.readFileSync(path.join(root, '.env')));
  const project = isolated ? `renyqo-val-${profile}` : 'renyqo-runtime';
  const db = isolated
    ? `postgresql://renyqo:${random()}@db:5432/renyqo_e2e`
    : source.MIGRATION_DATABASE_URL;
  const admin = new URL(db);
  const api = new URL(
    isolated
      ? `postgresql://renyqo_api:${random()}@db:5432/renyqo_e2e`
      : source.DATABASE_URL,
  );
  const worker = new URL(
    isolated
      ? `postgresql://renyqo_documents:${random()}@db:5432/renyqo_e2e`
      : source.DOCUMENT_WORKER_DATABASE_URL,
  );
  if (
    !isolated &&
    (!['localhost', '127.0.0.1'].includes(admin.hostname) ||
      admin.port !== '5433' ||
      admin.pathname !== '/renyqo_dev')
  )
    throw new Error('Expected existing local development database');
  for (const url of [api, worker]) {
    if (
      url.pathname !== admin.pathname ||
      url.hostname !== admin.hostname ||
      url.port !== admin.port ||
      !url.password ||
      url.username === admin.username
    )
      throw new Error('Dedicated same-database logins required');
  }
  for (const url of [admin, api, worker]) {
    url.hostname = 'db';
    url.port = '5432';
  }
  const aws = {
    LOCAL_RUNTIME: 'renyqo-moto',
    LOCAL_AWS_ENDPOINT: 'https://moto',
    AWS_ACCESS_KEY_ID: 'renyqo-local-only',
    AWS_SECRET_ACCESS_KEY: 'renyqo-local-only',
    AWS_EC2_METADATA_DISABLED: 'true',
    AWS_ENDPOINT_URL: 'https://moto',
    AWS_REGION: 'eu-central-1',
    AWS_ENDPOINT_URL_S3: 'https://s3.eu-central-1.amazonaws.com',
    AWS_ENDPOINT_URL_SQS: 'https://moto',
    NODE_EXTRA_CA_CERTS: '/local-ca.crt',
    NODE_ENV: 'production',
    DOCUMENTS_S3_BUCKET: 'renyqo-local-documents',
    DOCUMENTS_AWS_ACCOUNT_ID: '123456789012',
    DOCUMENTS_SCAN_QUEUE_URL:
      'https://sqs.eu-central-1.amazonaws.com/123456789012/renyqo-local-document-scan',
    DOCUMENTS_GUARDDUTY_PLAN_ARN:
      'arn:aws:guardduty:eu-central-1:123456789012:malware-protection-plan/local',
    ...require('./storage-config.cjs').storageConfig(directory),
  };
  writeEnv(path.join(directory, 'worker.env'), {
    ...aws,
    DOCUMENT_WORKER_DATABASE_URL: worker,
  });
  writeEnv(path.join(directory, 'verifier.env'), {
    ...aws,
    MIGRATION_DATABASE_URL: admin,
    DATABASE_URL: api,
    DOCUMENT_WORKER_DATABASE_URL: worker,
  });
  if (isolated)
    writeEnv(path.join(directory, 'migration.env'), {
      MIGRATION_DATABASE_URL: admin,
      APPLICATION_DATABASE_URL: api,
      DOCUMENT_WORKER_DATABASE_URL: worker,
    });
  const app = Object.fromEntries(
    Object.entries(source).filter(
      ([key]) =>
        !/^(AWS_|DOCUMENT|MIGRATION_|APPLICATION_DATABASE|DATABASE_URL|E2E_|NODE_|LOCAL_)/.test(
          key,
        ),
    ),
  );
  writeEnv(path.join(directory, 'api.env'), {
    ...(isolated
      ? {
          PORT: 3000,
          FRONTEND_URL: 'https://renyqo-local.invalid',
          SESSION_SECRET: random(),
          CLOUDINARY_FOLDER: 'local-validation',
          OPENAI_API_KEY: 'local-disabled',
          OPENAI_LISTING_MODEL: 'local-disabled',
          OPENAI_TRANSCRIPTION_MODEL: 'local-disabled',
          AI_RATE_LIMIT_WINDOW_MS: 60000,
          AI_TEXT_RATE_LIMIT: 1,
          AI_PDF_RATE_LIMIT: 1,
          AI_AUDIO_RATE_LIMIT: 1,
          SES_FROM_EMAIL: 'local@example.invalid',
        }
      : {}),
    ...app,
    ...aws,
    NODE_ENV: 'development',
    DATABASE_URL: isolated ? api : source.DATABASE_URL,
    AWS_ENDPOINT_URL_S3: `https://127.0.0.1:${isolated ? '4667' : '4567'}`,
    LOCAL_S3_ENDPOINT: `https://127.0.0.1:${isolated ? '4667' : '4567'}`,
    AWS_ENDPOINT_URL: `https://127.0.0.1:${isolated ? '4666' : '4566'}`,
    LOCAL_AWS_ENDPOINT: `https://127.0.0.1:${isolated ? '4666' : '4566'}`,
    NODE_EXTRA_CA_CERTS: path.join(directory, 'certs', 'ca.crt'),
  });
  writeEnv(path.join(directory, 'compose.env'), {
    LOCAL_PROJECT: project,
    LOCAL_DIRECTORY: directory.replaceAll('\\', '/'),
    LOCAL_IMAGE: isolated
      ? `renyqo-validation:${profile}-prod`
      : 'renyqo-local-runtime:development',
    LOCAL_MIGRATION_IMAGE: isolated
      ? `renyqo-validation:${profile}-migrate`
      : 'renyqo-local-runtime:migrate',
    LOCAL_PURPOSE: isolated ? 'validation' : 'development',
    LOCAL_DISPOSABLE: String(isolated),
    LOCAL_DB_VOLUME: isolated ? `${project}-data` : 'renyqo-app_postgres_data',
    LOCAL_STORAGE_VOLUME: `${project}-documents`,
    LOCAL_STORAGE_PORT: isolated ? 4667 : 4567,
    LOCAL_DB_USER: decodeURIComponent(admin.username),
    LOCAL_DB_PASSWORD: decodeURIComponent(admin.password),
    LOCAL_DB_NAME: admin.pathname.slice(1),
    LOCAL_MOTO_PORT: isolated ? 4666 : 4566,
  });
  fs.writeFileSync(
    path.join(directory, 'manifest.json'),
    JSON.stringify(
      {
        project,
        isolated,
        createdAt: new Date().toISOString(),
        resources: [],
        status: 'initialized',
      },
      null,
      2,
    ),
  );
  console.log(
    'Profile initialized. No existing services were changed. Generate certificates next.',
  );
}

function certificates(profile, config) {
  const directory = config.LOCAL_DIRECTORY;
  const id = execFileSync(
    'docker',
    [
      'create',
      '--rm',
      '--name',
      `${config.LOCAL_PROJECT}-certificates`,
      '--label',
      'io.renyqo.project=renyqo-app',
      '--label',
      `io.renyqo.run=${config.LOCAL_PROJECT}`,
      '--label',
      `io.renyqo.purpose=${config.LOCAL_PURPOSE}`,
      '--label',
      `io.renyqo.disposable=${config.LOCAL_DISPOSABLE}`,
      '--network',
      'none',
      '--mount',
      `type=bind,source=${directory}/certs,target=/certs`,
      '--mount',
      `type=bind,source=${root.replaceAll('\\', '/')}/infra/local/certificates.py,target=/generate.py,readonly`,
      '--entrypoint',
      'python',
      'motoserver/moto:5.1.18',
      '/generate.py',
    ],
    { encoding: 'utf8' },
  ).trim();
  fs.appendFileSync(
    path.join(directory, 'helper-containers.jsonl'),
    JSON.stringify({
      id,
      name: `${config.LOCAL_PROJECT}-certificates`,
      removedOnExit: true,
    }) + '\n',
    { mode: 0o600 },
  );
  execFileSync('docker', ['start', '-a', id], { stdio: 'inherit' });
}
module.exports = { initialize, certificates, root };
