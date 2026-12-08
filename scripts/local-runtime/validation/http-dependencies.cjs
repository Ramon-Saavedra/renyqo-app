const assert = require('node:assert/strict');
const fs = require('node:fs');
const { Client: PgClient } = require('pg');
const {
  PutBucketPolicyCommand,
  DeleteBucketPolicyCommand,
  DeleteObjectCommand,
} = require('@aws-sdk/client-s3');
const { clients } = require('../config.cjs');
const { Client, waitApi } = require('./http-client.cjs');
const state = JSON.parse(fs.readFileSync('/tmp/http-state.json'));
const mode = process.argv[2];
let stage = mode;
async function run() {
  const provider = new Client(),
    applicant = new Client(),
    outsider = new Client();
  if (mode === 'sessions') {
    await waitApi();
    for (const [key, client] of [
      ['provider', provider],
      ['applicant', applicant],
      ['outsider', outsider],
    ])
      await client.login(state.users[key].email);
    fs.writeFileSync(
      '/tmp/http-cookies.json',
      JSON.stringify({
        provider: provider.cookie,
        applicant: applicant.cookie,
        outsider: outsider.cookie,
      }),
    );
    console.log(JSON.stringify({ authenticatedSessionsPrepared: true }));
    return;
  }
  const cookies = JSON.parse(fs.readFileSync('/tmp/http-cookies.json'));
  for (const [key, client] of [
    ['provider', provider],
    ['applicant', applicant],
    ['outsider', outsider],
  ])
    client.cookie = cookies[key];
  const content = `/provider/applications/${state.applicationId}/documents/${state.file.id}/content`;
  if (mode === 'database-down') {
    const response = await provider.request(content, {
      workspaceId: state.workspaceId,
    });
    assert([500, 503].includes(response.status));
    assert(!Buffer.isBuffer(response.body));
    console.log(
      JSON.stringify({
        databaseUnavailableRejected: true,
        httpStatus: response.status,
        returnedDocumentBytes: false,
      }),
    );
    return;
  }
  const db = new PgClient({
    connectionString: process.env.MIGRATION_DATABASE_URL,
  });
  await db.connect();
  const aws = clients();
  const before = (
    await db.query(
      'SELECT id,state,version_id,etag,checksum FROM application_document_files WHERE id=$1',
      [state.file.id],
    )
  ).rows[0];
  try {
    if (mode === 'bucket-deny')
      await aws.s3.send(
        new PutBucketPolicyCommand({
          Bucket: state.file.bucket,
          Policy: JSON.stringify({
            Version: '2012-10-17',
            Statement: [
              {
                Effect: 'Deny',
                Principal: '*',
                Action: ['s3:GetObject', 's3:GetObjectVersion', 's3:PutObject'],
                Resource: [`arn:aws:s3:::${state.file.bucket}/*`],
              },
            ],
          }),
        }),
      );
    if (mode === 'missing-version')
      await aws.s3.send(
        new DeleteObjectCommand({
          Bucket: state.file.bucket,
          Key: state.file.storage_key,
          VersionId: state.file.version_id,
        }),
      );
    stage = 'download';
    const response = await provider.request(content, {
      workspaceId: state.workspaceId,
    });
    const unavailable = [
      'storage-down',
      'bucket-deny',
      'missing-version',
    ].includes(mode);
    assert.equal(response.status, unavailable ? 503 : 200);
    if (unavailable)
      assert.equal(
        response.body.message,
        'Document storage is temporarily unavailable',
      );
    stage = 'advisory-capabilities';
    const list = await provider.request(
      `/provider/applications/${state.applicationId}/document-requests`,
      { workspaceId: state.workspaceId },
    );
    assert.equal(list.status, 200);
    const document = list.body
      .flatMap((row) => row.documents)
      .find((file) => file.id === state.file.id);
    assert.equal(document.canDownload, true);
    assert.equal(document.canReview, state.file.reviewed_at === null);
    assert.equal(
      document.state,
      'AVAILABLE',
      'Do not falsify canonical scan history',
    );
    stage = 'unauthorized-access';
    assert(
      [403, 404].includes(
        (
          await outsider.request(
            `/applicant/applications/${state.applicationId}/documents/${state.file.id}/content`,
          )
        ).status,
      ),
    );
    assert(
      [403, 404].includes(
        (
          await provider.request(content, {
            workspaceId: require('node:crypto').randomUUID(),
          })
        ).status,
      ),
    );
    stage = 'unrelated-public-api';
    assert.equal((await new Client().request('/listings')).status, 200);
    if (['storage-down', 'bucket-deny'].includes(mode)) {
      stage = 'failed-upload';
      const upload = await applicant.upload(
        state.applicationId,
        state.requests[1],
      );
      assert.equal(upload.status, 503);
      const failed = (
        await db.query(
          'SELECT state,version_id,failure_reason FROM application_document_files WHERE request_id=$1 ORDER BY created_at DESC LIMIT 1',
          [state.requests[1]],
        )
      ).rows[0];
      assert.equal(failed.state, 'failed');
      assert.equal(failed.version_id, null);
      assert.equal(failed.failure_reason, 'STORAGE_FAILED');
    }
    if (mode === 'create-pending') {
      stage = 'pending-upload-without-queue';
      const upload = await applicant.upload(
        state.applicationId,
        state.requests[1],
      );
      assert.equal(upload.status, 201);
      assert.equal(upload.body.state, 'PROCESSING');
      assert.equal(upload.body.canDownload, false);
      const file = (
        await db.query('SELECT * FROM application_document_files WHERE id=$1', [
          upload.body.id,
        ])
      ).rows[0];
      assert(file.version_id);
      fs.writeFileSync('/tmp/pending-file.json', JSON.stringify(file));
    }
    const after = (
      await db.query(
        'SELECT id,state,version_id,etag,checksum FROM application_document_files WHERE id=$1',
        [state.file.id],
      )
    ).rows[0];
    assert.deepEqual(after, before);
    console.log(
      JSON.stringify({
        mode,
        httpStatus: response.status,
        truthfulDetailedAvailability: true,
        unrelatedAPIStillAvailable: true,
        unauthorizedDenied: true,
        canonicalBindingUnchanged: true,
      }),
    );
  } finally {
    if (mode === 'bucket-deny')
      await aws.s3.send(
        new DeleteBucketPolicyCommand({ Bucket: state.file.bucket }),
      );
    aws.s3.destroy();
    aws.sqs.destroy();
    await db.end();
  }
}
void run().catch((error) => {
  console.error(
    JSON.stringify({
      signal: 'HTTP_DEPENDENCY_CHECK_FAILED',
      stage,
      code: error.code || error.name,
      expected: typeof error.expected === 'number' ? error.expected : undefined,
      actual: typeof error.actual === 'number' ? error.actual : undefined,
    }),
  );
  process.exitCode = 1;
});
