const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');

function applyOverlay(root, target, files) {
  return files.map((name) => {
    if (
      !/^(src|prisma|test)\/[a-zA-Z0-9_./-]+$/.test(name) ||
      name.split('/').includes('..')
    )
      throw new Error('PRODUCT_OVERLAY_PATH_REFUSED');
    const source = path.join(root, name);
    if (!fs.existsSync(source)) {
      if (fs.existsSync(path.join(target, name)))
        fs.unlinkSync(path.join(target, name));
      return { file: name, deleted: true };
    }
    if (
      !fs.lstatSync(source).isFile() ||
      fs.realpathSync(source) !== path.resolve(source)
    )
      throw new Error('PRODUCT_OVERLAY_SYMLINK_REFUSED');
    const bytes = fs.readFileSync(source);
    fs.mkdirSync(path.dirname(path.join(target, name)), { recursive: true });
    fs.writeFileSync(path.join(target, name), bytes);
    return {
      file: name,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
  });
}
function workingTreeOverlay(root, target) {
  const git = (args) =>
    execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' })
      .split('\0')
      .filter(Boolean);
  const files = [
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
  return applyOverlay(root, target, files);
}
module.exports = { applyOverlay, workingTreeOverlay };
