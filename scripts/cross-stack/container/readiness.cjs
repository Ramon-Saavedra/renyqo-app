// Reuse emulator provisioning and production role assertions without giving the
// long-running supervisor a migration/administrator credential.
const http = require('node:http');
const { setTimeout: delay } = require('node:timers/promises');
const {
  clients,
  diagnostic,
} = require('/app/scripts/local-runtime/config.cjs');
const { provision } = require('/app/scripts/local-runtime/provision.cjs');
const { roles } = require('/app/scripts/local-runtime/database.cjs');
let verifiedAt = 0;
let stopped = false;
const server = http.createServer((_request, response) => {
  const ready = Date.now() - verifiedAt < 20000;
  response.writeHead(ready ? 200 : 503, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify({ ready }));
});
server.listen(8099, '0.0.0.0');
const abort = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => {
    stopped = true;
    abort.abort();
    server.close();
  });
async function main() {
  const aws = clients();
  try {
    while (!stopped) {
      try {
        await provision(aws, true);
        await roles();
        verifiedAt = Date.now();
      } catch (error) {
        verifiedAt = 0;
        console.error(
          JSON.stringify({
            signal: 'CROSS_DEPENDENCY_UNAVAILABLE',
            code: diagnostic(error),
          }),
        );
      }
      try {
        await delay(5000, undefined, { signal: abort.signal });
      } catch {
        if (!stopped) throw new Error('READINESS_DELAY_FAILED');
      }
    }
  } finally {
    aws.s3.destroy();
    aws.sqs.destroy();
  }
}
main().catch(() => {
  console.error('CROSS_READINESS_FAILED');
  process.exitCode = 1;
  server.close();
});
