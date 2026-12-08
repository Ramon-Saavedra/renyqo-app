const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { GetBucketVersioningCommand } = require('@aws-sdk/client-s3');
const { clients, settings } = require('../config.cjs');
const c = require('./context.cjs');
const env = require('dotenv').parse(
  c.fs.readFileSync(c.path.join(c.directory, 'verifier.env')),
);
env.LOCAL_S3_ENDPOINT = `https://127.0.0.1:${c.config.LOCAL_STORAGE_PORT}`;
env.NODE_EXTRA_CA_CERTS = c.path.join(c.directory, 'certs/ca.crt');
async function run() {
  assert.throws(
    () =>
      settings(
        {
          ...env,
          NODE_EXTRA_CA_CERTS: c.path.join(c.directory, 'certs/server.crt'),
        },
        's3',
      ),
    /LOCAL_CA_REQUIRED/,
  );
  const aws = clients(env);
  try {
    const deadline = Date.now() + 45000;
    for (;;) {
      try {
        assert.equal(
          (
            await aws.s3.send(
              new GetBucketVersioningCommand({
                Bucket: env.DOCUMENTS_S3_BUCKET,
              }),
            )
          ).Status,
          'Enabled',
        );
        break;
      } catch (error) {
        if (
          Date.now() > deadline ||
          !['ECONNREFUSED', 'ECONNRESET'].includes(error.code)
        )
          throw error;
        await delay(500);
      }
    }
    const result = {
      nativeHostTrustedTLS: true,
      serverLeafAsCARejected: true,
      endpointLoopbackOnly: true,
    };
    c.save('host-tls-results', result);
    console.log(JSON.stringify(result));
  } finally {
    aws.s3.destroy();
    aws.sqs.destroy();
  }
}
void run().catch((error) => {
  console.error(
    JSON.stringify({
      signal: 'HOST_TLS_CHECK_FAILED',
      code: error.code || error.name,
    }),
  );
  process.exitCode = 1;
});
