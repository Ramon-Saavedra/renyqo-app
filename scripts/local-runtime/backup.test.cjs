const { test: nodeTest } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const b = require('./backup-files.cjs');
const { verify } = require('./restore.cjs');

nodeTest(
  'restore rejects missing, corrupted or incomplete components and changed encryption key before allocation',
  () => {
    const source = b.fs.mkdtempSync(
      b.path.join(os.tmpdir(), 'renyqo-backup-test-'),
    );
    const paths = [
      'postgres.tar',
      'documents.tar',
      ...b.files.map((f) => 'profile/' + f),
    ];
    try {
      for (const file of paths) {
        b.fs.mkdirSync(b.path.dirname(b.path.join(source, file)), {
          recursive: true,
        });
        b.fs.writeFileSync(
          b.path.join(source, file),
          file.endsWith('storage.env')
            ? `WEED_S3_SSE_KEK=${'a'.repeat(64)}\n`
            : 'synthetic',
        );
      }
      const manifest = {
        format: 1,
        consistency: 'stopped-clean-postgres',
        provider: 'seaweedfs',
        postgresMajor: 16,
        database: 'renyqo_e2e',
        databaseImage: 'pg',
        storageImage: 'storage',
        keyFingerprint: b.keyFingerprint(b.path.join(source, 'profile')),
        files: Object.fromEntries(
          paths.map((f) => [
            f,
            {
              sha256: b.hash(b.path.join(source, f)),
              bytes: b.fs.statSync(b.path.join(source, f)).size,
            },
          ]),
        ),
      };
      const save = () =>
        b.fs.writeFileSync(
          b.path.join(source, 'manifest.json'),
          JSON.stringify(manifest),
        );
      save();
      assert.equal(verify(source).format, 1);
      b.fs.appendFileSync(b.path.join(source, 'documents.tar'), 'corrupt');
      assert.throws(() => verify(source), /BACKUP_INTEGRITY_FAILED/);
      b.fs.writeFileSync(b.path.join(source, 'documents.tar'), 'synthetic');
      const key = b.path.join(source, 'profile/storage.env');
      b.fs.writeFileSync(key, `WEED_S3_SSE_KEK=${'b'.repeat(64)}\n`);
      manifest.files['profile/storage.env'] = {
        sha256: b.hash(key),
        bytes: b.fs.statSync(key).size,
      };
      save();
      assert.throws(() => verify(source), /BACKUP_ENCRYPTION_KEY_INVALID/);
      b.fs.unlinkSync(key);
      assert.throws(() => verify(source), /BACKUP_COMPONENT_MISSING/);
      delete manifest.files['profile/storage.env'];
      save();
      assert.throws(() => verify(source), /BACKUP_MANIFEST_INCOMPLETE/);
    } finally {
      b.fs.rmSync(source, { recursive: true });
    }
  },
);
