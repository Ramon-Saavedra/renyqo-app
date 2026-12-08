const assert = require('node:assert/strict');
const fs = require('node:fs');
const { Client } = require('./http-client.cjs');
const sqs = require('@aws-sdk/client-sqs');
const state = JSON.parse(fs.readFileSync('/tmp/http-state.json'));
const cookies = JSON.parse(fs.readFileSync('/tmp/http-cookies.json'));
async function run() {
  const client = new sqs.SQSClient({
    region: 'eu-central-1',
    endpoint: 'https://moto',
    useQueueUrlAsEndpoint: false,
    maxAttempts: 1,
    credentials: {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID,
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
    },
  });
  const provider = new Client(),
    applicant = new Client();
  provider.cookie = cookies.provider;
  applicant.cookie = cookies.applicant;
  try {
    const url = (
      await client.send(
        new sqs.GetQueueUrlCommand({ QueueName: 'renyqo-local-document-scan' }),
      )
    ).QueueUrl;
    await client.send(
      new sqs.SendMessageCommand({
        QueueUrl: url,
        MessageBody: '{"synthetic":"queue-durability-probe"}',
      }),
    );
    assert.equal(
      (
        await client.send(
          new sqs.GetQueueAttributesCommand({
            QueueUrl: url,
            AttributeNames: ['ApproximateNumberOfMessages'],
          }),
        )
      ).Attributes.ApproximateNumberOfMessages,
      '1',
    );
    await client.send(new sqs.DeleteQueueCommand({ QueueUrl: url }));
    await assert.rejects(
      client.send(
        new sqs.GetQueueUrlCommand({ QueueName: 'renyqo-local-document-scan' }),
      ),
      (error) => /Queue/.test(error.name),
    );
    assert.equal(
      (
        await provider.request(
          `/provider/applications/${state.applicationId}/documents/${state.file.id}/content`,
          { workspaceId: state.workspaceId },
        )
      ).status,
      200,
    );
    const upload = await applicant.upload(
      state.applicationId,
      state.requests[1],
    );
    assert.equal(upload.status, 201);
    assert.equal(upload.body.state, 'PROCESSING');
    assert.equal(upload.body.canDownload, false);
    await assert.rejects(
      client.send(
        new sqs.GetQueueUrlCommand({ QueueName: 'renyqo-local-document-scan' }),
      ),
      (error) => /Queue/.test(error.name),
    );
    console.log(
      JSON.stringify({
        missingQueueDidNotStopAPI: true,
        queuedProbeLostOnDeletion: true,
        unscannedUploadRemainsProcessing: true,
        pendingId: upload.body.id,
      }),
    );
  } finally {
    client.destroy();
  }
}
void run().catch((error) => {
  console.error(
    JSON.stringify({
      signal: 'QUEUE_HTTP_CHECK_FAILED',
      code: error.code || error.name,
    }),
  );
  process.exitCode = 1;
});
