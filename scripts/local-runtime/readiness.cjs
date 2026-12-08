const http = require('node:http');
const { setTimeout: delay } = require('node:timers/promises');
const { clients, diagnostic } = require('./config.cjs');
const { provision } = require('./provision.cjs');
const { consistency, roles } = require('./database.cjs');

let state = { ready: false, code: 'STARTING' };
let stopped = false;
let lastCode;
const server = http.createServer((request, response) => {
  const fresh = state.ready && Date.now() - state.verifiedAt < 20000;
  response.writeHead(fresh ? 200 : 503, {
    'Content-Type': 'application/json',
  });
  response.end(
    JSON.stringify(
      fresh
        ? state
        : { ready: false, code: state.code || 'VERIFICATION_STALE' },
    ),
  );
});
server.listen(8099, '0.0.0.0');
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => {
    stopped = true;
    server.close();
  });

async function check() {
  for (const key of [
    'MIGRATION_DATABASE_URL',
    'DATABASE_URL',
    'DOCUMENT_WORKER_DATABASE_URL',
  ]) {
    const url = new URL(process.env[key]);
    if (
      url.hostname !== 'db' ||
      url.port !== '5432' ||
      !['postgresql:', 'postgres:'].includes(url.protocol) ||
      !['/renyqo_dev', '/renyqo_e2e'].includes(url.pathname) ||
      (url.searchParams.get('schema') || 'public') !== 'public'
    )
      throw new Error('LOCAL_CONFIGURATION_INCOMPATIBLE');
  }
  const aws = clients();
  const watchdog = setTimeout(() => {
    console.error(JSON.stringify({ signal: 'VERIFICATION_TIMEOUT' }));
    process.exit(1);
  }, 60000);
  try {
    await provision(aws, true);
    const data = await consistency(aws.s3);
    await roles();
    const {
      ApplicationDocumentConfigService,
    } = require('../../dist/application-documents/application-document-config.service');
    const { ConfigService } = require('@nestjs/config');
    new ApplicationDocumentConfigService(
      new ConfigService(process.env),
    ).validateWorker();
    return {
      ready: true,
      verifiedAt: Date.now(),
      infrastructureRestored: true,
      ...data,
    };
  } finally {
    aws.s3.destroy();
    aws.sqs.destroy();
    clearTimeout(watchdog);
  }
}

async function run() {
  while (!stopped) {
    try {
      state = await check();
    } catch (error) {
      state = { ready: false, code: diagnostic(error) };
    }
    const code = state.ready ? 'LOCAL_RUNTIME_READY' : state.code;
    if (code !== lastCode) {
      console.log(JSON.stringify({ signal: code }));
      lastCode = code;
    }
    await delay(5000);
  }
}
if (require.main === module)
  void run().catch(() => {
    process.exitCode = 1;
    server.close();
  });
