const fs = require('node:fs');
const assert = require('node:assert/strict');
const { Client: PgClient } = require('pg');
const {
  SendMessageCommand,
  GetQueueAttributesCommand,
} = require('@aws-sdk/client-sqs');
const { clients } = require('../config.cjs');
const { provision } = require('../provision.cjs');
const eventFor = require('./scan-event.cjs');
const { Client } = require('./http-client.cjs');
const state = JSON.parse(fs.readFileSync('/tmp/http-state.json'));
async function run() {
  const db = new PgClient({
    connectionString: process.env.MIGRATION_DATABASE_URL,
  });
  await db.connect();
  assert.equal(
    (await db.query('SELECT current_database() AS name')).rows[0].name,
    'renyqo_e2e',
  );
  const aws = clients();
  const mode = process.argv[2];
  try {
    const pending = JSON.parse(fs.readFileSync('/tmp/untagged-file.json'));
    const file = (
      await db.query('SELECT * FROM application_document_files WHERE id=$1', [
        pending.id,
      ])
    ).rows[0];
    const queue = await provision(aws, false);
    if (mode === 'send' || mode === 'mismatch' || mode === 'duplicate') {
      const event = eventFor(file);
      if (mode === 'mismatch')
        event.detail.s3ObjectDetails.versionId = state.historicalVersion;
      for (let i = 0; i < (mode === 'duplicate' ? 2 : 1); i++)
        await aws.sqs.send(
          new SendMessageCommand({
            QueueUrl: queue,
            MessageBody: JSON.stringify(event),
          }),
        );
      console.log(
        JSON.stringify({
          mode,
          resultEventsSent: mode === 'duplicate' ? 2 : 1,
          realMalwareScan: false,
        }),
      );
      return;
    }
    const { Attributes: attrs } = await aws.sqs.send(
      new GetQueueAttributesCommand({
        QueueUrl: queue,
        AttributeNames: [
          'ApproximateNumberOfMessages',
          'ApproximateNumberOfMessagesNotVisible',
        ],
      }),
    );
    if (mode === 'queued') assert.equal(attrs.ApproximateNumberOfMessages, '1');
    if (mode === 'inflight') {
      assert.equal(file.state, 'processing');
      assert.equal(attrs.ApproximateNumberOfMessagesNotVisible, '1');
    }
    if (mode === 'empty' || mode === 'bound') {
      assert.equal(attrs.ApproximateNumberOfMessages, '0');
      assert.equal(attrs.ApproximateNumberOfMessagesNotVisible, '0');
    }
    if (mode === 'bound') {
      assert.equal(file.state, 'available');
      const before = JSON.parse(fs.readFileSync('/tmp/scan-finalized.json'));
      assert.equal(file.version_id, before.version_id);
      assert.equal(file.available_at.toISOString(), before.available_at);
      assert.equal(file.scan_verdict, before.scan_verdict);
    }
    if (mode === 'remember')
      fs.writeFileSync('/tmp/scan-finalized.json', JSON.stringify(file));
    const provider = await new Client().login(state.users.provider.email);
    const outsider = await new Client().login(state.users.outsider.email);
    const route = `/provider/applications/${state.applicationId}/documents/${file.id}/content`;
    if (mode !== 'bound' && mode !== 'remember') {
      assert.equal(file.state, 'processing');
      const response = await provider.request(route, {
        workspaceId: state.workspaceId,
      });
      assert.notEqual(response.status, 200);
    }
    assert(
      [401, 403, 404].includes(
        (await outsider.request(route, { workspaceId: state.workspaceId }))
          .status,
      ),
    );
    console.log(
      JSON.stringify({
        mode,
        pendingOrCanonicalStateValid: true,
        unauthorizedDenied: true,
      }),
    );
  } finally {
    aws.s3.destroy();
    aws.sqs.destroy();
    await db.end();
  }
}
void run().catch((error) => {
  console.error(
    JSON.stringify({
      signal: 'SCAN_RECOVERY_TEST_FAILED',
      mode: process.argv[2],
      code: error.code || error.name,
    }),
  );
  process.exitCode = 1;
});
