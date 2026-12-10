const { test } = require('node:test');
const assert = require('node:assert/strict');
const { assess } = require('../../test/cross-stack/manifest.cjs');
function report(results = [{ status: 'passed' }]) {
  return {
    suites: [
      { specs: [{ id: 'phase1', tests: [{ status: 'expected', results }] }] },
    ],
    stats: { skipped: 0, flaky: 0, unexpected: 0 },
  };
}
test('requires actual execution, not successful discovery', () => {
  assert.equal(assess(report([]), report([]), 0, 0).passed, false);
  assert.equal(assess(report([]), null, 0, null).passed, false);
});
test('accepts one complete execution of every discovered test', () =>
  assert.equal(assess(report([]), report(), 0, 0).passed, true));
test('fails empty, partial, duplicated, failed and retried acceptance', () => {
  assert.equal(assess({ suites: [] }, report(), 0, 0).passed, false);
  const partial = report();
  partial.suites[0].specs.push({ id: 'missing', tests: [] });
  assert.equal(assess(partial, report(), 0, 0).passed, false);
  const duplicate = report();
  duplicate.suites[0].specs.push(duplicate.suites[0].specs[0]);
  assert.equal(assess(duplicate, duplicate, 0, 0).passed, false);
  assert.equal(
    assess(report([]), report([{ status: 'failed' }]), 0, 1).passed,
    false,
  );
  assert.equal(
    assess(
      report([]),
      report([{ status: 'failed' }, { status: 'passed' }]),
      0,
      0,
    ).passed,
    false,
  );
});
