const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
async function rentalRunner(state, compose, docker) {
  const privateDir =
    state.browserDirectory || path.join(state.directory, 'private/browser');
  const evidence = path.join(state.directory, 'evidence');
  const observer = state.jobs?.observer || 'observer';
  const runner = state.jobs?.runner || 'runner';
  const aggregate = path.join(evidence, 'rental-acceptance.json');
  if (fs.existsSync(aggregate))
    fs.copyFileSync(
      aggregate,
      path.join(evidence, `rental-acceptance-${Date.now()}.json`),
    );
  fs.writeFileSync(
    aggregate,
    JSON.stringify({ passed: false, stage: 'preflight', run: state.project }),
  );
  async function observe(nonce, requestId = randomUUID()) {
    if (!['preflight', 'offline', 'final', 'evidence'].includes(nonce))
      throw new Error('OBSERVER_REQUEST_REFUSED');
    fs.writeFileSync(
      path.join(privateDir, 'observer-request.json'),
      JSON.stringify({ nonce, requestId }),
    );
    const previous = path.join(evidence, `observer-${nonce}.json`);
    if (fs.existsSync(previous))
      fs.copyFileSync(
        previous,
        path.join(evidence, `observer-${nonce}-${Date.now()}.json`),
      );
    await compose(
      [
        'up',
        '--no-recreate',
        '--abort-on-container-exit',
        '--exit-code-from',
        observer,
        observer,
      ],
      `observer-${nonce}`,
    );
    const report = JSON.parse(
      fs.readFileSync(path.join(evidence, `observer-${nonce}.json`)),
    );
    if (
      !report.passed ||
      report.run !== state.project ||
      report.requestId !== requestId
    )
      throw new Error('RENTAL_OBSERVER_FAILED');
    return report;
  }
  await observe('preflight');
  await compose(['up', '--no-recreate', '-d', runner], 'browser');
  const id = (await compose(['ps', '-aq', runner], 'browser')).output.trim();
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('RUNNER_IDENTITY_REFUSED');
  const definition = require('../../test/cross-stack/suites.cjs').suite(
    state.suite,
  );
  const deadline = Date.now() + definition.timeoutMs;
  let offlineObserved = false;
  let exit;
  const samples = [];
  const sampleFile = path.join(evidence, 'runner-memory-samples.json');
  if (fs.existsSync(sampleFile))
    fs.copyFileSync(
      sampleFile,
      path.join(evidence, `runner-memory-samples-${Date.now()}.json`),
    );
  let sampledAt = 0;
  while (Date.now() < deadline) {
    const request = path.join(privateDir, 'offline-observation-request.json');
    if (!offlineObserved && fs.existsSync(request)) {
      await observe('offline', JSON.parse(fs.readFileSync(request)).requestId);
      offlineObserved = true;
    }
    const status = JSON.parse(
      (
        await docker(
          ['inspect', '--format', '{{json .State}}', id],
          'browser-status',
        )
      ).output,
    );
    if (!status.Running) {
      exit = status.ExitCode;
      break;
    }
    if (Date.now() - sampledAt > 5000) {
      const sample = JSON.parse(
        (
          await docker(
            ['stats', '--no-stream', '--format', '{{json .}}', id],
            'browser-metrics',
          )
        ).output,
      );
      samples.push({
        at: new Date().toISOString(),
        memory: sample.MemUsage,
        cpu: sample.CPUPerc,
      });
      fs.writeFileSync(sampleFile, JSON.stringify(samples, null, 2));
      sampledAt = Date.now();
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  await docker(['logs', id], 'browser');
  if (exit !== 0) await observe('evidence').catch(() => {});
  if (exit !== 0)
    throw Object.assign(
      new Error(
        exit === undefined ? 'RENTAL_RUNNER_TIMEOUT' : 'RENTAL_BROWSER_FAILED',
      ),
      { exitCode: exit },
    );
  if (definition.scenarios.includes('lifecycle') && !offlineObserved)
    throw new Error('OFFLINE_CORROBORATION_MISSING');
  const final = await observe('final');
  fs.writeFileSync(
    aggregate,
    JSON.stringify(
      {
        passed: true,
        run: state.project,
        backend: state.backend,
        frontend: state.frontend,
        suiteHash: state.revisions?.at(-1)?.suiteHash || state.suiteHash,
        database: final.completedAt,
        offlineObserved,
      },
      null,
      2,
    ),
  );
}
module.exports = { rentalRunner };
