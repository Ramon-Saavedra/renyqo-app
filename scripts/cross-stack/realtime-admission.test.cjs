const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  delay,
} = require('../../test/cross-stack/support/realtime-admission.cjs');
test('browser admission waits for the measured handshake window without changing the product limit', () => {
  assert.equal(delay([], 100000), 0);
  assert.equal(delay(Array(39).fill(100000), 100001), 0);
  assert.equal(delay(Array(40).fill(100000), 100001), 59999);
  assert.equal(delay(Array(40).fill(100000), 160000), 0);
  assert.equal(delay([99000, ...Array(39).fill(100000)], 100000), 59000);
});
