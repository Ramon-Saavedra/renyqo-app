const { randomUUID } = require('node:crypto');
// Test-only GuardDuty result envelope. Sending it does not scan bytes; callers
// must explicitly supply simulated evidence, never present it as a scan request.
module.exports = (file) => ({
  version: '0',
  id: randomUUID(),
  source: 'aws.guardduty',
  account: process.env.DOCUMENTS_AWS_ACCOUNT_ID,
  region: 'eu-central-1',
  resources: [process.env.DOCUMENTS_GUARDDUTY_PLAN_ARN],
  time: new Date().toISOString(),
  'detail-type': 'GuardDuty Malware Protection Object Scan Result',
  detail: {
    schemaVersion: '1.0',
    resourceType: 'S3_OBJECT',
    scanStatus: 'COMPLETED',
    s3ObjectDetails: {
      bucketName: file.bucket,
      objectKey: file.storage_key,
      versionId: file.version_id,
      eTag: file.etag,
    },
    scanResultDetails: { scanResultStatus: 'NO_THREATS_FOUND' },
  },
});
