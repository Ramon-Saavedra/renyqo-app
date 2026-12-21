const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  assertNodeRuntime,
} = require('../../test/cross-stack/execution-preflight.cjs');
test('runtime gate rejects inherited incompatible Node versions', () => {
  assert.doesNotThrow(() => assertNodeRuntime('v22.24.0'));
  for (const version of ['v26.14.0', 'v22.23.5', 'v24.14.0'])
    assert.throws(() => assertNodeRuntime(version), /RUNNER_NODE_MISMATCH/);
});

test('execution preflight resolves execution-source inside the suite tree', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '../../test/cross-stack/execution-preflight.cjs'),
    'utf8',
  );
  assert.doesNotMatch(source, /\.\.\/\.\.\/scripts/);
  assert.match(source, /require\('\.\/execution-source\.cjs'\)/);
});
