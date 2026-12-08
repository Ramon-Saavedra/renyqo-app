const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');

function storageConfig(directory) {
  const accessKey = `renyqo-local-${randomBytes(8).toString('hex')}`;
  const secretKey = randomBytes(32).toString('hex');
  const config = {
    identities: [
      {
        name: 'renyqo-local',
        account: { id: '123456789012' },
        credentials: [{ accessKey, secretKey }],
        actions: [
          'Admin:renyqo-local-documents',
          'Read:renyqo-local-documents',
          'Write:renyqo-local-documents',
          'List:renyqo-local-documents',
          'Tagging:renyqo-local-documents',
        ],
      },
    ],
    accounts: [{ id: '123456789012', displayName: 'Renyqo local' }],
  };
  fs.writeFileSync(
    path.join(directory, 'storage.json'),
    JSON.stringify(config, null, 2),
    { mode: 0o600, flag: 'wx' },
  );
  fs.writeFileSync(
    path.join(directory, 'storage.env'),
    `WEED_S3_SSE_KEK=${randomBytes(32).toString('hex')}\n`,
    { mode: 0o600, flag: 'wx' },
  );
  return {
    LOCAL_STORAGE_PROVIDER: 'seaweedfs',
    LOCAL_S3_ENDPOINT: 'https://storage',
    AWS_ACCESS_KEY_ID: accessKey,
    AWS_SECRET_ACCESS_KEY: secretKey,
  };
}
module.exports = { storageConfig };
