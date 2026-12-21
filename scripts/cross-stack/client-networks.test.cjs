const test = require('node:test');
const assert = require('node:assert/strict');
const { serviceNames } = require('./client-networks.cjs');
const {
  clientServiceName,
  beginClientCohort,
  clientProxy,
} = require('../../test/cross-stack/support/client-network.cjs');
const { suite } = require('../../test/cross-stack/suites.cjs');
test('one genuine network client per cohort, one production API, no shard collisions', () => {
  for (const name of [
    'infrastructure',
    'phase3a-realtime-repro',
    'phase3a-focused',
    'phase3b',
  ]) {
    const services = serviceNames(name);
    assert.equal(new Set(services).size, services.length);
    for (const scenario of suite(name).scenarios)
      assert.ok(services.includes(clientServiceName(scenario)));
    assert.ok(services.every((service) => service.startsWith('client-')));
  }
  assert.equal(serviceNames('phase3a-focused').length, 14);
  assert.equal(serviceNames('phase3b').length, 31);
});
test('browser contexts use a cohort-specific proxy without credentials or routing headers', () => {
  beginClientCohort('withdraw-active');
  assert.deepEqual(clientProxy(), {
    server: 'http://client-withdraw-active:3128',
  });
  assert.throws(() => beginClientCohort('../escape'), /CLIENT_COHORT_REFUSED/);
  beginClientCohort('withdraw-waiting');
  assert.notEqual(clientProxy().server, 'http://client-withdraw-active:3128');
});
