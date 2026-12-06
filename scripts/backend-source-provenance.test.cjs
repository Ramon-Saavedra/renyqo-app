const { test: nodeTest } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { mkdtempSync, writeFileSync, rmSync, mkdirSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve, dirname } = require('node:path');
const { verifyTree, identity } = require('./backend-source-provenance.cjs');

nodeTest(
  'verifies copied source and rejects edits and manifest tampering',
  () => {
    const root = mkdtempSync(join(tmpdir(), 'backend-provenance-'));
    try {
      mkdirSync(join(root, 'test'));
      writeFileSync(join(root, 'test', 'new.ts'), 'original\n');
      const files = [
        {
          path: 'test/new.ts',
          bytes: 9,
          sha256: createHash('sha256').update('original\n').digest('hex'),
        },
      ];
      const manifest = { files, digest: identity(files) };
      assert.equal(verifyTree(manifest, root), manifest.digest);
      writeFileSync(join(root, 'test', 'new.ts'), 'edited\n');
      assert.throws(() => verifyTree(manifest, root), /content mismatch/);
      files[0].sha256 = 'tampered';
      assert.throws(() => verifyTree(manifest, root), /Manifest integrity/);
      files[0].path = '../outside.ts';
      manifest.digest = identity(files);
      assert.throws(() => verifyTree(manifest, root), /Unsafe manifest path/);
    } finally {
      assert.equal(dirname(root), resolve(tmpdir()));
      rmSync(root, { recursive: true, force: true });
    }
  },
);
