const { test } = require('node:test');
const assert = require('node:assert/strict');
const { classify, assessShutdown } = require('./shutdown.cjs');
const gateway = {
  id: 'one',
  name: 'gateway',
  labels: { 'com.docker.compose.service': 'gateway' },
  running: false,
  exitCode: 0,
};
const ack = [
  {
    signal: 'GATEWAY_DRAIN_COMPLETE',
    durationMs: 42,
    remainingSockets: 0,
    remainingRequests: 0,
    remainingWebSockets: 0,
    forcedSockets: 0,
    forcedWebSockets: 0,
  },
];
test('requires a positive gateway acknowledgement and zero exit', () => {
  assert.equal(classify(gateway, { running: true }, ack).category, 'graceful');
  assert.equal(classify(gateway, { running: true }).accepted, false);
  assert.equal(
    classify(gateway, { running: true }, [{ ...ack[0], remainingSockets: 1 }])
      .accepted,
    false,
  );
  assert.equal(
    classify(gateway, { running: true }, [{ ...ack[0], durationMs: 8000 }])
      .accepted,
    false,
  );
});
test('distinguishes process force, failure, running and bounded connection drain', () => {
  assert.equal(
    classify({ ...gateway, exitCode: 137 }, { running: true }, ack).category,
    'forced',
  );
  assert.equal(
    classify({ ...gateway, oomKilled: true }, { running: true }, ack).category,
    'forced',
  );
  assert.equal(
    classify({ ...gateway, exitCode: 1 }, { running: true }, ack).category,
    'unexpected-failure',
  );
  assert.equal(
    classify({ ...gateway, running: true }, { running: true }, ack).category,
    'still-running',
  );
  assert.equal(
    classify(gateway, { running: true }, [{ ...ack[0], forcedSockets: 1 }])
      .category,
    'bounded-drain',
  );
});
test('refuses missing resources and does not call prior stopped containers newly graceful', () => {
  assert.equal(
    assessShutdown({ containers: [gateway] }, { containers: [] }, 1, {}).passed,
    false,
  );
  assert.equal(classify(gateway, gateway, ack).category, 'previously-stopped');
  assert.equal(classify(gateway, gateway).accepted, false);
});
