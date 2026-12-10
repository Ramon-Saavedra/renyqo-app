const { test } = require('node:test');
const assert = require('node:assert/strict');
const { assessRentalShutdown } = require('./rental-shutdown.cjs');
const container = (id, service, exitCode = 0, running = false) => ({
  id,
  labels: { 'com.docker.compose.service': service },
  exitCode,
  running,
});
const state = { jobs: { runner: 'runner-r2' } };
test('preserves historical failures while verifying the current attempt', () => {
  const data = {
    containers: [container('old', 'runner', 1), container('new', 'runner-r2')],
  };
  const report = assessRentalShutdown(state, data, data, 1, {});
  assert.equal(report.passed, false);
  assert.equal(report.currentAttemptVerified, true);
  assert.equal(report.historicalJobs[0].exitCode, 1);
});
test('cannot exempt a current failure, running historical resource or missing identity', () => {
  const good = {
    containers: [container('old', 'runner', 1), container('new', 'runner-r2')],
  };
  for (const after of [
    { containers: [good.containers[0], container('new', 'runner-r2', 137)] },
    { containers: [container('old', 'runner', 1, true), good.containers[1]] },
    { containers: [good.containers[1]] },
    {
      containers: [...good.containers, container('unknown', 'runner-r999', 1)],
    },
  ])
    assert.equal(
      assessRentalShutdown(state, good, after, 1, {}).currentAttemptVerified,
      false,
    );
});
