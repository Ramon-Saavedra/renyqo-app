const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  captureSuiteExecutionSource,
  verifySuiteExecutionSource,
} = require('./execution-source.cjs');

test('execution source capture and verify rejects suite drift', (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cross-exec-src-'));
  const suite = path.join(temp, 'suite');
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const source = path.join(__dirname, '../../test/cross-stack');
  fs.cpSync(source, suite, { recursive: true });
  const expected = captureSuiteExecutionSource(suite, 'infrastructure');
  verifySuiteExecutionSource(suite, expected, 'infrastructure');
  fs.appendFileSync(path.join(suite, 'suites.cjs'), '\n');
  assert.throws(
    () => verifySuiteExecutionSource(suite, expected, 'infrastructure'),
    /EXECUTION_SOURCE_MISMATCH:suites.cjs/,
  );
});
test('all scenario/support/preflight files and the exact file set are verified', (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cross-source-all-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  fs.cpSync(path.join(__dirname, '../../test/cross-stack'), temp, {
    recursive: true,
  });
  for (const relative of [
    'support/phase3a.cjs',
    'support/phase3b.cjs',
    'execution-preflight.cjs',
  ]) {
    const expected = captureSuiteExecutionSource(temp, 'phase3b');
    const file = path.join(temp, relative),
      original = fs.readFileSync(file);
    fs.appendFileSync(file, '\n');
    assert.throws(
      () => verifySuiteExecutionSource(temp, expected, 'phase3b'),
      /EXECUTION_SOURCE_MISMATCH/,
    );
    fs.writeFileSync(file, original);
  }
  const expected = captureSuiteExecutionSource(temp, 'phase3b');
  fs.writeFileSync(
    path.join(temp, 'support/new-file.cjs'),
    'module.exports = {};',
  );
  assert.throws(
    () => verifySuiteExecutionSource(temp, expected, 'phase3b'),
    /FILESET_MISMATCH/,
  );
  fs.unlinkSync(path.join(temp, 'support/new-file.cjs'));
  fs.unlinkSync(path.join(temp, 'support/phase3a.cjs'));
  assert.throws(
    () => verifySuiteExecutionSource(temp, expected, 'phase3b'),
    /FILESET_MISMATCH/,
  );
  assert.throws(
    () => verifySuiteExecutionSource(temp, expected, 'phase3a-focused'),
    /CONFIG_MISMATCH/,
  );
});
