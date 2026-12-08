const { test: nodeTest } = require('node:test');
const assert = require('node:assert/strict');
const { diagnostic, settings } = require('./config.cjs');
const { verifyVersions } = require('./database.cjs');

nodeTest(
  'local safeguards reject cloud endpoints and ambient credentials before network access',
  () => {
    for (const endpoint of [
      'https://s3.amazonaws.com',
      'http://127.0.0.1:4566',
      'https://moto.example.com',
      'https://user:password@moto',
      'https://moto/other',
    ]) {
      assert.throws(
        () =>
          settings({
            LOCAL_RUNTIME: 'renyqo-moto',
            LOCAL_AWS_ENDPOINT: endpoint,
          }),
        /LOCAL_CONFIGURATION/,
      );
    }
  },
);

nodeTest(
  'diagnostics never return arbitrary error text, keys, or payloads',
  () => {
    assert.equal(
      diagnostic({ name: 'secret=not-for-logs', message: 'sensitive body' }),
      'INFRASTRUCTURE_UNAVAILABLE',
    );
    assert.equal(
      diagnostic({ cause: { code: 'ERR_TLS_CERT_ALTNAME_INVALID' } }),
      'ERR_TLS_CERT_ALTNAME_INVALID',
    );
    assert.equal(
      diagnostic({ name: 'QueueDoesNotExist' }),
      'QueueDoesNotExist',
    );
  },
);

nodeTest(
  'canonical exact-version loss is fatal and never writes replacement data',
  async () => {
    const calls = [];
    const row = {
      id: 'synthetic',
      bucket: 'renyqo-local-documents',
      storage_key: 'synthetic',
      version_id: 'original-version',
      checksum: 'hash',
      size: 12,
      mime_type: 'application/pdf',
      etag: 'etag',
    };
    const missing = {
      send: async (command) => {
        calls.push(command);
        throw { $metadata: { httpStatusCode: 404 } };
      },
    };
    await assert.rejects(
      verifyVersions(missing, [row]),
      /DOCUMENT_DATA_UNRECOVERABLE/,
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].constructor.name, 'HeadObjectCommand');
    assert.equal(calls[0].input.VersionId, 'original-version');
    const valid = {
      send: async () => ({
        VersionId: row.version_id,
        Metadata: { sha256: row.checksum, 'upload-attempt': row.id },
        ContentLength: row.size,
        ContentType: row.mime_type,
        ETag: '"etag"',
      }),
    };
    assert.equal(await verifyVersions(valid, [row]), 1);
    await assert.rejects(
      verifyVersions(valid, [{ ...row, version_id: 'missing-version' }]),
      /DOCUMENT_DATA_UNRECOVERABLE/,
    );
  },
);
