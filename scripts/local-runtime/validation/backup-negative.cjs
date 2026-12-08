const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const b = require('../backup-files.cjs');
module.exports = function negatives(c, source) {
  const manifestPath = c.path.join(source, 'manifest.json');
  const manifestOriginal = c.fs.readFileSync(manifestPath);
  const manifest = JSON.parse(manifestOriginal);
  const rejected = `${c.profile}-rejected`;
  const results = [];
  const reject = (expected) => {
    const result = spawnSync(
      process.execPath,
      ['scripts/local-runtime/cli.cjs', 'restore', rejected, source],
      { cwd: c.root, encoding: 'utf8' },
    );
    assert.equal(result.status, 1);
    assert(result.stderr.includes(expected), result.stderr);
    assert(!c.fs.existsSync(c.path.join(c.root, '.local-runtime', rejected)));
    results.push({ expected, failedBeforeDestinationAllocation: true });
  };
  const documents = c.path.join(source, 'documents.tar');
  const renamed = c.path.join(source, 'documents.missing');
  c.fs.renameSync(documents, renamed);
  try {
    reject('BACKUP_COMPONENT_MISSING');
  } finally {
    c.fs.renameSync(renamed, documents);
  }
  const fd = c.fs.openSync(documents, 'r+');
  const byte = Buffer.alloc(1);
  c.fs.readSync(fd, byte, 0, 1, 100);
  try {
    c.fs.writeSync(fd, Buffer.from([byte[0] ^ 255]), 0, 1, 100);
    reject('BACKUP_INTEGRITY_FAILED');
  } finally {
    c.fs.writeSync(fd, byte, 0, 1, 100);
    c.fs.closeSync(fd);
  }
  const keyFile = c.path.join(source, 'profile/storage.env');
  const originalKey = c.fs.readFileSync(keyFile);
  c.fs.renameSync(keyFile, keyFile + '.missing');
  try {
    reject('BACKUP_COMPONENT_MISSING');
  } finally {
    c.fs.renameSync(keyFile + '.missing', keyFile);
  }
  try {
    c.fs.writeFileSync(keyFile, `WEED_S3_SSE_KEK=${'b'.repeat(64)}\n`);
    const changed = JSON.parse(manifestOriginal);
    changed.files['profile/storage.env'] = {
      sha256: b.hash(keyFile),
      bytes: c.fs.statSync(keyFile).size,
    };
    c.fs.writeFileSync(manifestPath, JSON.stringify(changed));
    reject('BACKUP_ENCRYPTION_KEY_INVALID');
  } finally {
    c.fs.writeFileSync(keyFile, originalKey);
    c.fs.writeFileSync(manifestPath, manifestOriginal);
  }
  try {
    const incomplete = JSON.parse(manifestOriginal);
    delete incomplete.files['postgres.tar'];
    c.fs.writeFileSync(manifestPath, JSON.stringify(incomplete));
    reject('BACKUP_MANIFEST_INCOMPLETE');
  } finally {
    c.fs.writeFileSync(manifestPath, manifestOriginal);
  }
  const volume = `renyqo-val-${rejected}-data`;
  c.docker(c.labelled(['volume', 'create']).concat([volume]));
  const [before] = JSON.parse(c.docker(['volume', 'inspect', volume]));
  reject('RESTORE_DESTINATION_EXISTS');
  assert.deepEqual(
    JSON.parse(c.docker(['volume', 'inspect', volume]))[0],
    before,
  );
  for (const [file, evidence] of Object.entries(manifest.files))
    assert.equal(b.hash(c.path.join(source, file)), evidence.sha256);
  c.save('backup-negative-results', results);
  c.save('refused-volume', {
    name: volume,
    unchanged: true,
    retainedForApprovedCleanup: true,
  });
  return {
    sixSafeFailures: true,
    originalBackupIntegrityRestored: true,
    existingVolumeUnchanged: true,
  };
};
