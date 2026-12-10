const { assessShutdown } = require('./shutdown.cjs');
function assessRentalShutdown(state, before, after, durationMs, events) {
  const all = assessShutdown(before, after, durationMs, events);
  const currentJobs = new Set(
    Object.values(
      state.jobs || {
        fixture: 'fixture',
        runner: 'runner',
        observer: 'observer',
      },
    ),
  );
  const knownJobs = new Set(['fixture', 'runner', 'observer']);
  for (const revision of state.revisions || [])
    for (const kind of ['fixture', 'runner', 'observer'])
      knownJobs.add(`${kind}-r${revision.revision}`);
  const historical = (c) => {
    const service = c.labels?.['com.docker.compose.service'];
    return knownJobs.has(service) && !currentJobs.has(service);
  };
  const currentAttempt = assessShutdown(
    { containers: before.containers.filter((c) => !historical(c)) },
    { containers: after.containers.filter((c) => !historical(c)) },
    durationMs,
    events,
  );
  const passed =
    all.identitiesPreserved &&
    !after.containers.some((c) => c.running) &&
    currentAttempt.passed;
  return {
    ...all,
    currentAttempt,
    currentAttemptVerified: passed,
    historicalJobs: after.containers
      .filter(historical)
      .map((c) => ({ id: c.id, exitCode: c.exitCode, running: c.running })),
  };
}
module.exports = { assessRentalShutdown };
