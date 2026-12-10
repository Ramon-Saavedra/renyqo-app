const { test } = require('node:test');
const assert = require('node:assert/strict');
const { coverage, required } = require('../../test/cross-stack/coverage.cjs');
const report = (titles) => ({
  suites: [{ suites: [{ specs: titles.map((title) => ({ title })) }] }],
});
test('required business coverage cannot shrink or acquire duplicates unnoticed', () => {
  assert.equal(coverage(report(required)).passed, true);
  for (const titles of [
    [],
    required.slice(1),
    [...required, required[0]],
    [...required.slice(1), 'unrelated passing test'],
  ])
    assert.equal(coverage(report(titles)).passed, false);
});
