const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function listWorkingTreeOverlayFiles(root) {
  const git = (args) =>
    execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' })
      .split('\0')
      .filter(Boolean);
  return [
    ...new Set([
      ...git([
        'diff',
        '--no-renames',
        '--name-only',
        '-z',
        'HEAD',
        '--',
        'src',
        'prisma',
        'test',
      ]),
      ...git([
        'ls-files',
        '--others',
        '--exclude-standard',
        '-z',
        '--',
        'src',
        'prisma',
        'test',
      ]),
    ]),
  ].sort();
}

function assertWorkingTreeOverlayRecorded(root, productOverlay) {
  const files = listWorkingTreeOverlayFiles(root);
  if (!files.length) return { files, productOverlay };
  const recorded = new Set((productOverlay || []).map((entry) => entry.file));
  const missing = files.filter((file) => !recorded.has(file));
  if (missing.length) {
    throw new Error(`OVERLAY_INCOMPLETE:${missing.join(',')}`);
  }
  return { files, productOverlay };
}

function assertBackendOverlayApplied(backendDirectory, productOverlay) {
  for (const entry of productOverlay || []) {
    if (entry.deleted) {
      if (fs.existsSync(path.join(backendDirectory, entry.file)))
        throw new Error(`OVERLAY_DELETE_PENDING:${entry.file}`);
      continue;
    }
    const bytes = fs.readFileSync(path.join(backendDirectory, entry.file));
    const { createHash } = require('node:crypto');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (sha256 !== entry.sha256)
      throw new Error(`OVERLAY_HASH_MISMATCH:${entry.file}`);
  }
}

module.exports = {
  listWorkingTreeOverlayFiles,
  assertWorkingTreeOverlayRecorded,
  assertBackendOverlayApplied,
};
