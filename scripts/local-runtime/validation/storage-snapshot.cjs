const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { Client } = require('pg');
const {
  GetObjectCommand,
  HeadObjectCommand,
  GetObjectTaggingCommand,
} = require('@aws-sdk/client-s3');
const { clients } = require('../config.cjs');
const state = JSON.parse(fs.readFileSync('/tmp/http-state.json'));
async function capture(s3, file, version, expected) {
  const input = {
    Bucket: file.bucket,
    Key: file.storage_key,
    VersionId: version,
    ExpectedBucketOwner: '123456789012',
  };
  const head = await s3.send(new HeadObjectCommand(input));
  const object = await s3.send(new GetObjectCommand(input));
  const tags = await s3.send(new GetObjectTaggingCommand(input));
  const bytes = await object.Body.transformToByteArray();
  const checksum = createHash('sha256').update(bytes).digest('hex');
  assert.equal(checksum, expected);
  assert.equal(head.Metadata.sha256, expected);
  assert.equal(head.Metadata['upload-attempt'], file.id);
  assert.equal(head.VersionId, version);
  assert.equal(head.ContentLength, bytes.length);
  assert.equal(head.ContentType, file.mime_type);
  assert.equal(head.ServerSideEncryption, 'AES256');
  return {
    version,
    checksum,
    metadata: head.Metadata,
    size: head.ContentLength,
    type: head.ContentType,
    etag: head.ETag,
    encryption: head.ServerSideEncryption,
    tags: tags.TagSet,
  };
}
async function snapshot() {
  const aws = clients();
  const db = new Client({
    connectionString: process.env.MIGRATION_DATABASE_URL,
  });
  await db.connect();
  try {
    const file = (
      await db.query(
        'SELECT id,bucket,storage_key,version_id,etag,checksum,size,mime_type,state FROM application_document_files WHERE id=$1',
        [state.file.id],
      )
    ).rows[0];
    assert.equal(file.state, 'available');
    const versions = [];
    for (const [version, expected] of [
      [file.version_id, file.checksum],
      [state.historicalVersion, state.historicalChecksum],
    ]) {
      versions.push(await capture(aws.s3, file, version, expected));
    }
    const output = { canonicalBinding: file, versions };
    if (process.argv.includes('--all-bindings')) {
      output.boundVersions = [];
      const { rows } = await db.query(
        'SELECT id,bucket,storage_key,version_id,etag,checksum,size,mime_type,state FROM application_document_files WHERE version_id IS NOT NULL ORDER BY id',
      );
      for (const row of rows) {
        const evidence = await capture(
          aws.s3,
          row,
          row.version_id,
          row.checksum,
        );
        assert.equal(evidence.size, row.size);
        assert.equal(
          evidence.etag.replaceAll('"', ''),
          row.etag.replaceAll('"', ''),
        );
        output.boundVersions.push({ binding: row, evidence });
      }
    }
    console.log(JSON.stringify(output));
  } finally {
    aws.s3.destroy();
    aws.sqs.destroy();
    await db.end();
  }
}
void snapshot().catch((error) => {
  console.error(
    JSON.stringify({
      signal: 'STORAGE_SNAPSHOT_FAILED',
      code: error.code || error.name,
    }),
  );
  process.exitCode = 1;
});
