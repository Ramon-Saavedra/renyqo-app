const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { assertBackendOverlayApplied } = require('./overlay-preflight.cjs');

test('overlay preflight rejects backend overlay hash drift', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'overlay-backend-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'test/cross-stack/example.cjs');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'module.exports = {};\n');
  assert.throws(
    () =>
      assertBackendOverlayApplied(root, [
        { file: 'test/cross-stack/example.cjs', sha256: 'deadbeef' },
      ]),
    /OVERLAY_HASH_MISMATCH:test\/cross-stack\/example.cjs/,
  );
});
