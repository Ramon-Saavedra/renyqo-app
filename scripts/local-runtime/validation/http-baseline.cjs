const assert = require('node:assert/strict');
const fs = require('node:fs');
const { Client: PgClient } = require('pg');
const { createHash } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const {
  PutObjectTaggingCommand,
  PutObjectCommand,
} = require('@aws-sdk/client-s3');
const { SendMessageCommand } = require('@aws-sdk/client-sqs');
const { clients } = require('../config.cjs');
const { provision } = require('../provision.cjs');
const { Client, waitApi } = require('./http-client.cjs');
const fixture = JSON.parse(fs.readFileSync('/tmp/runtime-fixture.json'));
const bytes = Buffer.from('%PDF-1.4\n% Synthetic runtime document\n%%EOF');
let stage = 'login';
async function baseline() {
  await waitApi();
  const provider = await new Client().login(fixture.users.provider.email);
  const applicant = await new Client().login(fixture.users.applicant.email);
  const outsider = await new Client().login(fixture.users.outsider.email);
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
    stage = 'provider-request';
    const reuse = process.argv.includes('--resume-requests');
    const created = await provider.request(
      `/provider/applications/${fixture.applicationId}/document-requests`,
      {
        method: reuse ? 'GET' : 'POST',
        workspaceId: fixture.workspaceId,
        body: reuse
          ? undefined
          : { requests: [{ type: 'SCHUFA' }, { type: 'INCOME_PROOF' }] },
      },
    );
    assert.equal(created.status, reuse ? 200 : 201);
    if (reuse)
      created.body = ['SCHUFA', 'INCOME_PROOF'].map((type) =>
        created.body.find((row) => row.type === type),
      );
    assert.equal(created.body.length, 2);
    assert(created.body.every(Boolean));
    stage = 'applicant-upload';
    const upload = await applicant.upload(
      fixture.applicationId,
      created.body[0].id,
    );
    assert.equal(upload.status, 201);
    assert.equal(upload.body.state, 'PROCESSING');
    const file = (
      await db.query('SELECT * FROM application_document_files WHERE id=$1', [
        upload.body.id,
      ])
    ).rows[0];
    assert(file.version_id && file.version_id !== 'null');
    stage = 'simulated-scan';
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
    const queueUrl = await provision(aws, false);
    const event = require('./scan-event.cjs')(file);
    await aws.sqs.send(
      new SendMessageCommand({
        QueueUrl: queueUrl,
        MessageBody: JSON.stringify(event),
      }),
    );
    const deadline = Date.now() + 60000;
    for (;;) {
      const current = (
        await db.query(
          'SELECT state FROM application_document_files WHERE id=$1',
          [file.id],
        )
      ).rows[0];
      if (current.state === 'available') break;
      if (Date.now() > deadline) throw new Error('Finalization timed out');
      await delay(500);
    }
    stage = 'authorized-provider-download';
    const contentPath = `/provider/applications/${fixture.applicationId}/documents/${file.id}/content`;
    const download = await provider.request(contentPath, {
      workspaceId: fixture.workspaceId,
    });
    assert.equal(download.status, 200);
    assert.deepEqual(download.body, bytes);
    stage = 'unauthorized-access';
    assert(
      [403, 404].includes(
        (
          await outsider.request(
            `/applicant/applications/${fixture.applicationId}/documents/${file.id}/content`,
          )
        ).status,
      ),
    );
    assert.equal((await new Client().request(contentPath)).status, 401);
    stage = 'historical-version';
    const otherBytes = Buffer.from(
      '%PDF-1.4\n% Different historical test bytes\n%%EOF',
    );
    const checksum = createHash('sha256').update(otherBytes).digest('hex');
    const historical = await aws.s3.send(
      new PutObjectCommand({
        Bucket: file.bucket,
        Key: file.storage_key,
        Body: otherBytes,
        ContentType: file.mime_type,
        ServerSideEncryption: 'AES256',
        ChecksumSHA256: Buffer.from(checksum, 'hex').toString('base64'),
        Metadata: { 'upload-attempt': file.id, sha256: checksum },
      }),
    );
    assert(historical.VersionId && historical.VersionId !== file.version_id);
    assert.deepEqual(
      (
        await provider.request(contentPath, {
          workspaceId: fixture.workspaceId,
        })
      ).body,
      bytes,
    );
    fs.writeFileSync(
      '/tmp/http-state.json',
      JSON.stringify(
        {
          ...fixture,
          requests: created.body.map((row) => row.id),
          file,
          historicalVersion: historical.VersionId,
          historicalChecksum: checksum,
        },
        null,
        2,
      ),
    );
    console.log(
      JSON.stringify({
        actualProviderWorkflow: true,
        existingRequestsReused: reuse,
        actualApplicantUpload: true,
        actualRestrictedWorkerFinalized: true,
        exactVersionAuthorizedDownload: true,
        unauthorizedDenied: true,
        historicalVersionCreated: true,
        realMalwareScan: false,
      }),
    );
  } finally {
    aws.s3.destroy();
    aws.sqs.destroy();
    await db.end();
  }
}
void baseline().catch((error) => {
  console.error(
    JSON.stringify({
      signal: 'HTTP_BASELINE_FAILED',
      stage,
      code: error.code || error.name,
      expected: error.expected,
      actual: error.actual,
    }),
  );
  process.exitCode = 1;
});
