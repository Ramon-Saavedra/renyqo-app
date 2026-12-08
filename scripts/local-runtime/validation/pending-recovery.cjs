const fs = require('node:fs');
const assert = require('node:assert/strict');
const { Client: PgClient } = require('pg');
const { PutObjectTaggingCommand } = require('@aws-sdk/client-s3');
const { GetQueueAttributesCommand } = require('@aws-sdk/client-sqs');
const { clients } = require('../config.cjs');
const { provision } = require('../provision.cjs');
const { Client } = require('./http-client.cjs');
const state = JSON.parse(fs.readFileSync('/tmp/http-state.json'));
const mode = process.argv[2];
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
  try {
    if (mode === 'load-pending') {
      assert(/^[a-f0-9-]{36}$/.test(process.argv[3] || ''));
      const file = (
        await db.query('SELECT * FROM application_document_files WHERE id=$1', [
          process.argv[3],
        ])
      ).rows[0];
      assert.equal(file.state, 'processing');
      assert(file.version_id);
      fs.writeFileSync('/tmp/pending-file.json', JSON.stringify(file));
      console.log(JSON.stringify({ pendingBindingLoaded: true }));
      return;
    }
    if (mode === 'tag-only') {
      const file = JSON.parse(fs.readFileSync('/tmp/pending-file.json'));
      await aws.s3.send(
        new PutObjectTaggingCommand({
          Bucket: file.bucket,
          Key: file.storage_key,
          VersionId: file.version_id,
          Tagging: {
            TagSet: [
              { Key: 'GuardDutyMalwareScanStatus', Value: 'NO_THREATS_FOUND' },
            ],
          },
        }),
      );
      await db.query(
        "UPDATE application_document_files SET recover_after=clock_timestamp()-interval '1 minute' WHERE id=$1",
        [file.id],
      );
      console.log(
        JSON.stringify({
          simulatedScanTagPersisted: true,
          sqsEventSent: false,
          realMalwareScan: false,
        }),
      );
      return;
    }
    const provider = await new Client().login(state.users.provider.email);
    if (mode === 'recovered') {
      const file = JSON.parse(fs.readFileSync('/tmp/pending-file.json'));
      const row = (
        await db.query(
          'SELECT state,version_id FROM application_document_files WHERE id=$1',
          [file.id],
        )
      ).rows[0];
      assert.equal(row.state, 'available');
      assert.equal(row.version_id, file.version_id);
      assert.equal(
        (
          await provider.request(
            `/provider/applications/${state.applicationId}/documents/${file.id}/content`,
            { workspaceId: state.workspaceId },
          )
        ).status,
        200,
      );
      const queue = await provision(aws, false);
      const { Attributes: attrs } = await aws.sqs.send(
        new GetQueueAttributesCommand({
          QueueUrl: queue,
          AttributeNames: [
            'ApproximateNumberOfMessages',
            'ApproximateNumberOfMessagesNotVisible',
          ],
        }),
      );
      assert.equal(attrs.ApproximateNumberOfMessages, '0');
      assert.equal(attrs.ApproximateNumberOfMessagesNotVisible, '0');
      console.log(
        JSON.stringify({
          actualWorkerRecoveredFromPersistedTag: true,
          originalVersionRetained: true,
          downloadAvailable: true,
          noQueueEventRequired: true,
          realMalwareScan: false,
        }),
      );
      return;
    }
    if (mode === 'create-untagged') {
      const current = (
        await db.query(
          'SELECT f.state FROM application_document_requests r LEFT JOIN application_document_files f ON f.id=r.current_file_id WHERE r.id=$1',
          [state.requests[1]],
        )
      ).rows[0];
      assert(
        current &&
          (!current.state || ['available', 'failed'].includes(current.state)),
      );
      let requestId = state.requests[1];
      if (current.state === 'available') {
        const replacement = await provider.request(
          `/provider/applications/${state.applicationId}/document-requests/${state.requests[1]}/replacements`,
          { method: 'POST', workspaceId: state.workspaceId, body: {} },
        );
        assert.equal(replacement.status, 201);
        state.requests[1] = replacement.body.id;
        requestId = replacement.body.id;
        fs.writeFileSync('/tmp/http-state.json', JSON.stringify(state));
      }
      const applicant = await new Client().login(state.users.applicant.email);
      const upload = await applicant.upload(state.applicationId, requestId);
      assert.equal(upload.status, 201);
      assert.equal(upload.body.state, 'PROCESSING');
      await db.query(
        "UPDATE application_document_files SET recover_after=clock_timestamp()-interval '1 minute' WHERE id=$1",
        [upload.body.id],
      );
      fs.writeFileSync(
        '/tmp/untagged-file.json',
        JSON.stringify({ id: upload.body.id }),
      );
      console.log(JSON.stringify({ unscannedUploadRemainsProcessing: true }));
      return;
    }
    const file = JSON.parse(fs.readFileSync('/tmp/untagged-file.json'));
    if (mode === 'expire-untagged') {
      await db.query(
        "UPDATE application_document_files SET expires_at=clock_timestamp()-interval '1 minute',recover_after=clock_timestamp()-interval '1 minute' WHERE id=$1",
        [file.id],
      );
      console.log(JSON.stringify({ syntheticClockAdvancedPastExpiry: true }));
      return;
    }
    const row = (
      await db.query(
        'SELECT state,failure_reason FROM application_document_files WHERE id=$1',
        [file.id],
      )
    ).rows[0];
    assert.equal(
      row.state,
      mode === 'assert-pending' ? 'processing' : 'failed',
    );
    if (mode !== 'assert-pending')
      assert.equal(row.failure_reason, 'PROCESSING_TIMEOUT');
    const listed = await provider.request(
      `/provider/applications/${state.applicationId}/document-requests`,
      { workspaceId: state.workspaceId },
    );
    assert.equal(
      listed.body
        .flatMap((request) => request.documents)
        .find((item) => item.id === file.id).canDownload,
      false,
    );
    console.log(
      JSON.stringify({
        mode,
        noFabricatedCleanVerdict: true,
        notPermanentlyStuck: mode !== 'assert-pending',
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
      signal: 'PENDING_RECOVERY_FAILED',
      mode,
      code: error.code || error.name,
      expected: error.expected,
      actual: error.actual,
    }),
  );
  process.exitCode = 1;
});
