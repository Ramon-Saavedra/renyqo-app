const fs = require('node:fs');
const path = require('node:path');
const { inventory } = require('./resources.cjs');
async function probe(state, { start, compose, docker, save }) {
  await start();
  const ready = path.join(state.directory, 'evidence/gateway-live-ready.json');
  if (fs.existsSync(ready)) throw new Error('LIVE_PROBE_ALREADY_EXECUTED');
  fs.writeFileSync(
    path.join(state.directory, 'private/browser/shutdown-probe-request.json'),
    '{}',
    { flag: 'wx' },
  );
  await compose(['up', '--no-recreate', '-d', 'runner'], 'gateway-probe');
  const deadline = Date.now() + 30000;
  while (!fs.existsSync(ready)) {
    if (Date.now() > deadline) throw new Error('LIVE_PROBE_NOT_READY');
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  const current = await inventory(state.project);
  const gateway = current.containers.find(
    (c) => c.labels?.['com.docker.compose.service'] === 'gateway',
  );
  const runner = current.containers.find(
    (c) => c.labels?.['com.docker.compose.service'] === 'runner',
  );
  const began = Date.now();
  await docker(['kill', '--signal', 'SIGINT', gateway.id], 'gateway-probe');
  const wait = await docker(['wait', runner.id], 'gateway-probe');
  const after = await inventory(state.project);
  const stopped = after.containers.find((c) => c.id === gateway.id);
  const logs = (
    await docker(
      ['logs', '--since', gateway.startedAt, gateway.id],
      'gateway-probe',
    )
  ).output;
  const events = logs.split('\n').flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });
  const started = events.find((e) => e.signal === 'GATEWAY_DRAIN_STARTED');
  const done = events.find((e) => e.signal === 'GATEWAY_DRAIN_COMPLETE');
  const client = JSON.parse(
    fs.readFileSync(
      path.join(state.directory, 'evidence/gateway-live-client.json'),
    ),
  );
  const report = {
    signal: 'SIGINT',
    gatewayExitCode: stopped.exitCode,
    oomKilled: stopped.oomKilled,
    durationMs: Date.now() - began,
    started,
    done,
    client,
  };
  report.passed =
    wait.output.trim() === '0' &&
    stopped.exitCode === 0 &&
    !stopped.oomKilled &&
    client.passed &&
    started?.requests > 0 &&
    started?.webSockets >= 2 &&
    done?.forcedSockets > 0 &&
    done.durationMs < 8000;
  fs.writeFileSync(
    path.join(state.directory, 'evidence/gateway-live-proof.json'),
    JSON.stringify(report, null, 2),
  );
  if (!report.passed) throw new Error('GATEWAY_LIVE_PROBE_FAILED');
  state.status = 'passed';
  state.gatewayLiveProbeVerified = true;
  save();
  return;
}
module.exports = { probe };
