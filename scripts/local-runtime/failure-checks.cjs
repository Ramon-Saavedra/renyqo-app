const assert = require('node:assert/strict');
const { Client } = require('pg');
const s3api = require('@aws-sdk/client-s3');
const sqsapi = require('@aws-sdk/client-sqs');
const { clients, bucket, diagnostic } = require('./config.cjs');
const { provision } = require('./provision.cjs');
const { consistency } = require('./database.cjs');
let stage = 'database-identity';

async function checks() {
  const db = new Client({
    connectionString: process.env.MIGRATION_DATABASE_URL,
  });
  await db.connect();
  assert.equal(
    (await db.query('SELECT current_database() AS name')).rows[0].name,
    'renyqo_e2e',
  );
  const aws = clients();
  try {
    const url = await provision(aws, false);
    stage = 'missing-queue';
    await aws.sqs.send(new sqsapi.DeleteQueueCommand({ QueueUrl: url }));
    await assert.rejects(provision(aws, false), (error) =>
      diagnostic(error).includes('Queue'),
    );
    await provision(aws, true);
    stage = 'missing-bucket';
    // Use an empty bucket for this phase, before document smoke creates any objects.
    await aws.s3.send(new s3api.DeleteBucketCommand({ Bucket: bucket }));
    await assert.rejects(
      provision(aws, false),
      (error) => error.$metadata?.httpStatusCode === 404,
    );
    await provision(aws, true);
    stage = 'versioning-mismatch';
    await aws.s3.send(
      new s3api.PutBucketVersioningCommand({
        Bucket: bucket,
        VersioningConfiguration: { Status: 'Suspended' },
      }),
    );
    await assert.rejects(
      provision(aws, true),
      /BUCKET_VERSIONING_INCOMPATIBLE/,
    );
    assert.equal(
      (
        await aws.s3.send(
          new s3api.GetBucketVersioningCommand({ Bucket: bucket }),
        )
      ).Status,
      'Suspended',
    );
    // Explicitly undo only our injected fault.
    await aws.s3.send(
      new s3api.PutBucketVersioningCommand({
        Bucket: bucket,
        VersioningConfiguration: { Status: 'Enabled' },
      }),
    );
    const queueUrl = await provision(aws, true);
    stage = 'queue-mismatch';
    await aws.sqs.send(
      new sqsapi.SetQueueAttributesCommand({
        QueueUrl: queueUrl,
        Attributes: { VisibilityTimeout: '30' },
      }),
    );
    await assert.rejects(
      provision(aws, true),
      /QUEUE_CONFIGURATION_INCOMPATIBLE/,
    );
    await aws.sqs.send(
      new sqsapi.SetQueueAttributesCommand({
        QueueUrl: queueUrl,
        Attributes: { VisibilityTimeout: '180' },
      }),
    );
    const unreachable = {
      ...process.env,
      MIGRATION_DATABASE_URL:
        'postgresql://not-used:not-used@127.0.0.1:1/renyqo_e2e',
    };
    const start = Date.now();
    stage = 'unavailable-database';
    await assert.rejects(
      consistency(aws.s3, unreachable),
      /DATABASE_UNAVAILABLE/,
    );
    assert(Date.now() - start < 6000);
    stage = 'invalid-tls';
    assert.throws(() =>
      clients({ ...process.env, NODE_EXTRA_CA_CERTS: '/certs-do-not-exist' }),
    );
    const leaf = require('node:fs').readFileSync('/local-ca.crt');
    const tls = new s3api.S3Client({
      forcePathStyle: true,
      region: 'eu-central-1',
      endpoint: 'https://moto',
      credentials: {
        accessKeyId: 'renyqo-local-only',
        secretAccessKey: 'renyqo-local-only',
      },
      requestHandler: {
        httpsAgent: new (require('node:https').Agent)({ ca: [] }),
        connectionTimeout: 2000,
      },
      maxAttempts: 1,
    });
    assert(leaf.length);
    try {
      await assert.rejects(
        tls.send(new s3api.HeadBucketCommand({ Bucket: bucket })),
        (error) => /CERT|VERIFY|SIGNATURE|ISSUER/.test(diagnostic(error)),
      );
    } finally {
      tls.destroy();
    }
    console.log(
      JSON.stringify({
        missingQueueDetectedAndRecreated: true,
        missingBucketDetectedAndRecreated: true,
        versioningMismatchRejectedWithoutRepair: true,
        queueMismatchRejected: true,
        databaseUnavailableBounded: true,
        invalidTLSRejected: true,
      }),
    );
  } finally {
    aws.s3.destroy();
    aws.sqs.destroy();
    await db.end();
  }
}
void checks().catch((error) => {
  console.error(
    JSON.stringify({
      stage,
      code: diagnostic(error),
      assertion: error.code === 'ERR_ASSERTION',
    }),
  );
  process.exitCode = 1;
});
