require('reflect-metadata');
const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
const { Client } = require('pg');
const { ConfigService } = require('@nestjs/config');
const { PutObjectTaggingCommand } = require('@aws-sdk/client-s3');
const {
  SendMessageCommand,
  GetQueueAttributesCommand,
} = require('@aws-sdk/client-sqs');
const { setTimeout: delay } = require('node:timers/promises');
const { clients, diagnostic } = require('./config.cjs');
const { provision } = require('./provision.cjs');
const {
  ApplicationDocumentConfigService,
} = require('../../dist/application-documents/application-document-config.service');
const {
  ApplicationDocumentStorageService,
} = require('../../dist/application-documents/application-document-storage.service');

async function smoke() {
  const db = new Client({
    connectionString: process.env.MIGRATION_DATABASE_URL,
  });
  await db.connect();
  assert.equal(
    (await db.query('SELECT current_database() AS name')).rows[0].name,
    'renyqo_e2e',
    'Smoke is isolated-only',
  );
  const count = async () =>
    (
      await db.query(
        'SELECT count(*)::int AS n FROM application_document_files',
      )
    ).rows[0].n;
  const before = await count();
  const config = new ApplicationDocumentConfigService(
    new ConfigService(process.env),
  );
  const storage = new ApplicationDocumentStorageService(config);
  const aws = clients();
  try {
    const url = await provision(aws, false);
    const bytes = Buffer.from(
      '%PDF-1.4\n% Synthetic runtime validation only\n%%EOF',
    );
    const file = {
      id: randomUUID(),
      bucket: config.bucket,
      storageKey: `documents/${randomUUID()}/${randomUUID()}`,
      checksum: createHash('sha256').update(bytes).digest('hex'),
      mimeType: 'application/pdf',
      size: bytes.length,
    };
    Object.assign(file, await storage.put(file, bytes));
    assert(file.versionId && file.versionId !== 'null');
    await aws.s3.send(
      new PutObjectTaggingCommand({
        Bucket: file.bucket,
        Key: file.storageKey,
        VersionId: file.versionId,
        Tagging: {
          TagSet: [
            { Key: 'GuardDutyMalwareScanStatus', Value: 'NO_THREATS_FOUND' },
          ],
        },
      }),
    );
    assert.equal(await storage.evidence(file), 'CLEAN');
    const stream = await storage.download(file);
    const chunks = [];
    for await (const chunk of stream.getStream()) chunks.push(chunk);
    assert.deepEqual(Buffer.concat(chunks), bytes);
    // Reinitialization must preserve the same exact version and its bytes.
    await provision(aws, true);
    await provision(aws, true);
    assert.equal(await storage.evidence(file), 'CLEAN');
    const event = {
      version: '0',
      id: randomUUID(),
      source: 'aws.guardduty',
      account: config.account,
      region: config.region,
      resources: [config.planArn],
      time: new Date().toISOString(),
      'detail-type': 'GuardDuty Malware Protection Object Scan Result',
      detail: {
        schemaVersion: '1.0',
        resourceType: 'S3_OBJECT',
        scanStatus: 'COMPLETED',
        s3ObjectDetails: {
          bucketName: file.bucket,
          objectKey: file.storageKey,
          versionId: file.versionId,
          eTag: file.etag,
        },
        scanResultDetails: { scanResultStatus: 'NO_THREATS_FOUND' },
      },
    };
    await aws.sqs.send(
      new SendMessageCommand({
        QueueUrl: url,
        MessageBody: JSON.stringify(event),
      }),
    );
    let acknowledged = false;
    const deadline = Date.now() + 45000;
    while (Date.now() < deadline) {
      const { Attributes: attrs } = await aws.sqs.send(
        new GetQueueAttributesCommand({
          QueueUrl: url,
          AttributeNames: [
            'ApproximateNumberOfMessages',
            'ApproximateNumberOfMessagesNotVisible',
          ],
        }),
      );
      if (
        attrs?.ApproximateNumberOfMessages === '0' &&
        attrs.ApproximateNumberOfMessagesNotVisible === '0'
      ) {
        acknowledged = true;
        break;
      }
      await delay(500);
    }
    assert(acknowledged, 'Actual worker must acknowledge the synthetic event');
    assert.equal(
      await count(),
      before,
      'Unknown synthetic document must not be published',
    );
    console.log(
      JSON.stringify({
        tlsVerified: true,
        actualStorageService: true,
        versionedUpload: true,
        checksumMetadataAndExactVersion: true,
        idempotentProvisioning: true,
        workerAcknowledged: true,
        canonicalRowsUnchanged: true,
        realMalwareScan: false,
      }),
    );
  } finally {
    storage.onModuleDestroy();
    aws.s3.destroy();
    aws.sqs.destroy();
    await db.end();
  }
}
if (require.main === module)
  void smoke().catch((error) => {
    console.error(diagnostic(error));
    process.exitCode = 1;
  });
module.exports = { smoke };
