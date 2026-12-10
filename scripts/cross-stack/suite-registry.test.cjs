const { test } = require('node:test');
const assert = require('node:assert/strict');
const { suite } = require('../../test/cross-stack/suites.cjs');
const { coverage } = require('../../test/cross-stack/coverage.cjs');
const report = (titles) => ({
  suites: [{ specs: titles.map((title) => ({ title })) }],
});
test('combined acceptance requires fourteen new scenarios and every original regression', () => {
  const original = suite('rental').required,
    all = suite('phase3a').required;
  assert.equal(original.length, 5);
  assert.equal(all.length, 19);
  assert.equal(new Set(all).size, 19);
  assert.equal(coverage(report(all), 'phase3a').passed, true);
  assert.equal(coverage(report(original), 'phase3a').passed, false);
  for (let i = 0; i < all.length; i++)
    assert.equal(
      coverage(report(all.filter((_, n) => n !== i)), 'phase3a').passed,
      false,
    );
  assert.throws(() => suite('anything'));
  assert.equal(coverage(report([...all, all[0]]), 'phase3a').passed, false);
});
