const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { ready } = require('./ready-client.cjs');
const { diagnostic } = require('./config.cjs');
const { clients } = require('./config.cjs');
const { GetQueueAttributesCommand } = require('@aws-sdk/client-sqs');
const stamp = '/tmp/renyqo-worker-ready';
let child;
let stopping = false;

async function stopChild() {
  fs.rmSync(stamp, { force: true });
  if (!child) return;
  const current = child;
  child = undefined;
  const exit = new Promise((resolve) => current.once('exit', resolve));
  current.kill('SIGTERM');
  await Promise.race([exit, delay(4000)]);
  if (current.exitCode === null) current.kill('SIGKILL');
}
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => {
    stopping = true;
    void stopChild();
  });

async function run() {
  const aws = clients();
  let previous;
  try {
    while (!stopping) {
      try {
        await ready();
        // Check queue availability; the child's successful poll confirms its actual DNS/TLS route.
        await aws.sqs.send(
          new GetQueueAttributesCommand({
            QueueUrl: process.env.DOCUMENTS_SCAN_QUEUE_URL,
            AttributeNames: ['QueueArn'],
          }),
        );
        if (!child) {
          child = spawn(
            process.execPath,
            ['dist/application-documents/worker/main.js'],
            {
              stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
              env: process.env,
            },
          );
          child.on('exit', () => {
            child = undefined;
            fs.rmSync(stamp, { force: true });
          });
          child.on('error', () => {
            child = undefined;
          });
          child.on('message', (message) => {
            if (message?.type === 'document-worker-poll-ready')
              fs.writeFileSync(stamp, String(Date.now()));
          });
        }
        previous = undefined;
      } catch (error) {
        await stopChild();
        const code = diagnostic(error);
        if (code !== previous)
          console.log(JSON.stringify({ signal: 'LOCAL_WORKER_WAITING', code }));
        previous = code;
      }
      await delay(3000);
    }
  } finally {
    await stopChild();
    aws.s3.destroy();
    aws.sqs.destroy();
  }
}
void run().catch((error) => {
  console.error(diagnostic(error));
  process.exitCode = 1;
});
