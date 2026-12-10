function classify(container, before, gatewayEvents = []) {
  const service = container.labels?.['com.docker.compose.service'];
  if (container.running) return { category: 'still-running', accepted: false };
  if (container.oomKilled || container.exitCode === 137)
    return { category: 'forced', accepted: false };
  if (container.exitCode === 143 && service === 'frontend')
    return {
      category: before?.running ? 'expected-signal' : 'previously-stopped',
      accepted: true,
    };
  if (container.exitCode !== 0)
    return { category: 'unexpected-failure', accepted: false };
  if (!before?.running && service !== 'gateway')
    return { category: 'previously-stopped', accepted: true };
  if (service === 'gateway') {
    const done = gatewayEvents.find(
      (e) => e.signal === 'GATEWAY_DRAIN_COMPLETE',
    );
    if (
      !done ||
      !Number.isFinite(done.durationMs) ||
      done.durationMs < 0 ||
      [
        'remainingSockets',
        'remainingRequests',
        'remainingWebSockets',
        'forcedSockets',
        'forcedWebSockets',
      ].some((key) => !Number.isInteger(done[key]) || done[key] < 0) ||
      done.durationMs >= 8000 ||
      done.remainingSockets ||
      done.remainingRequests ||
      done.remainingWebSockets
    )
      return { category: 'unverified', accepted: false };
    return {
      category: !before?.running
        ? 'previously-stopped'
        : done.forcedSockets || done.forcedWebSockets
          ? 'bounded-drain'
          : 'graceful',
      accepted: true,
      acknowledgement: done,
    };
  }
  return { category: 'graceful', accepted: true };
}
function assessShutdown(before, after, durationMs, gatewayEvents) {
  const containers = after.containers.map((c) => ({
    id: c.id,
    name: c.name,
    exitCode: c.exitCode,
    ...classify(
      c,
      before.containers.find((b) => b.id === c.id),
      gatewayEvents[c.id],
    ),
  }));
  const identitiesPreserved =
    before.containers.length === after.containers.length &&
    before.containers.every((b) => after.containers.some((a) => a.id === b.id));
  return {
    durationMs,
    identitiesPreserved,
    passed: identitiesPreserved && containers.every((c) => c.accepted),
    containers,
  };
}
module.exports = { classify, assessShutdown };
