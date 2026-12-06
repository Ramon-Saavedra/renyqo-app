// Content identity for backend validation; excludes ignored/private runtime state.
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { readFileSync, writeFileSync, lstatSync } = require('node:fs');
const { resolve, isAbsolute } = require('node:path');

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
function identity(files) {
  return sha256(JSON.stringify(files));
}
function source(root = process.cwd()) {
  const paths = execFileSync(
    'git',
    [
      '--no-optional-locks',
      'ls-files',
      '--cached',
      '--others',
      '--exclude-standard',
      '-z',
    ],
    { cwd: root, encoding: 'utf8' },
  );
  const files = [...new Set(paths.split('\0').filter(Boolean))]
    .sort()
    .map((path) => {
      if (/(^|\/)\.env(?!\.example$)|\.(key|pem|dump)$/.test(path))
        throw new Error(
          'Private runtime material must not enter source provenance',
        );
      const file = resolve(root, path);
      if (!lstatSync(file).isFile())
        throw new Error(`Not a regular source file: ${path}`);
      const bytes = readFileSync(file);
      return { path, sha256: sha256(bytes), bytes: bytes.length };
    });
  const baseline = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: root,
    encoding: 'utf8',
  }).trim();
  return { version: 1, baseline, digest: identity(files), files };
}
function verifyTree(manifest, root) {
  if (identity(manifest.files) !== manifest.digest)
    throw new Error('Manifest integrity mismatch');
  for (const entry of manifest.files) {
    if (
      isAbsolute(entry.path) ||
      entry.path.includes('\\') ||
      entry.path.split('/').includes('..')
    )
      throw new Error('Unsafe manifest path');
    const file = resolve(root, entry.path);
    if (!lstatSync(file).isFile()) throw new Error('Not a regular source file');
    const bytes = readFileSync(file);
    if (bytes.length !== entry.bytes || sha256(bytes) !== entry.sha256)
      throw new Error(`Source content mismatch: ${entry.path}`);
  }
  return manifest.digest;
}
if (require.main === module) {
  const [command, file, root = process.cwd()] = process.argv.slice(2);
  if (command === 'capture') {
    const manifest = source(root);
    writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n', {
      flag: 'wx',
    });
    console.log(
      JSON.stringify({ digest: manifest.digest, files: manifest.files.length }),
    );
  } else if (command === 'verify-tree' || command === 'verify') {
    const manifest = JSON.parse(readFileSync(file, 'utf8'));
    verifyTree(manifest, root);
    if (command === 'verify' && source(root).digest !== manifest.digest)
      throw new Error('Working-tree inventory changed');
    console.log(`Verified source ${manifest.digest}`);
  } else
    throw new Error('Use capture, verify or verify-tree with a manifest path');
}
module.exports = { source, verifyTree, identity };
