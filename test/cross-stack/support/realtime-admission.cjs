const fs = require('node:fs');
// All contexts share one gateway IP. Production allows 60 handshakes/minute.
// Reserve headroom for reconnects and navigations within the next actor journey.
const windowMs = 60000,
  limit = 40,
  handshakes = [];
function delay(attempts, now) {
  const recent = attempts.filter((at) => now - at < windowMs);
  return recent.length < limit
    ? 0
    : Math.max(0, Math.min(...recent) + windowMs - now);
}
function record() {
  const now = Date.now();
  while (handshakes.length && now - handshakes[0] >= windowMs)
    handshakes.shift();
  handshakes.push(now);
}
async function admit() {
  const started = Date.now();
  let wait;
  while ((wait = delay(handshakes, Date.now())) > 0) {
    if (Date.now() - started + wait > 90000)
      throw new Error('REALTIME_ADMISSION_BUDGET_EXHAUSTED');
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
  const waitedMs = Date.now() - started;
  fs.appendFileSync(
    '/evidence/realtime-admission.jsonl',
    JSON.stringify({
      at: new Date().toISOString(),
      waitedMs,
      recentObservedHandshakes: handshakes.filter(
        (at) => Date.now() - at < windowMs,
      ).length,
      budget: limit,
      windowMs,
    }) + '\n',
  );
}
module.exports = { delay, record, admit };
