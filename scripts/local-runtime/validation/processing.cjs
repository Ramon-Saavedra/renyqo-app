const a = require('./actions.cjs');
const { execFileSync } = require('node:child_process');
const cli = () =>
  execFileSync(
    process.execPath,
    ['scripts/local-runtime/cli.cjs', 'recover', a.profile],
    { stdio: 'pipe' },
  );
async function freshMoto() {
  const started = Date.now();
  a.docker(['restart', a.container('moto')]);
  await a.until(() => {
    const s = a.serviceState();
    return s.ready && s.verifiedAt > started;
  });
}
async function run() {
  await a.record('queue-loss-before-consumption', async () => {
    a.docker(['stop', '--timeout', '15', a.container('worker')]);
    a.probe('pending-recovery', 'create-untagged');
    a.probe('scan-recovery', 'send');
    a.probe('scan-recovery', 'queued');
    await freshMoto();
    a.probe('scan-recovery', 'empty');
    a.probe('pending-recovery', 'assert-pending');
    cli();
    await a.until(
      () =>
        a.docker([
          'inspect',
          '--format',
          '{{.State.Health.Status}}',
          a.container('worker'),
        ]) === 'healthy',
    );
    return {
      queuedResultReallyLost: true,
      unscannedVersionUnavailable: true,
      noScanRequestReplayed: true,
    };
  });
  await a.record('mismatched-version-result', async () => {
    a.probe('scan-recovery', 'mismatch');
    await a.until(() => {
      a.probe('scan-recovery', 'empty');
      return true;
    });
    return { wrongVersionIgnored: true, unauthorizedDenied: true };
  });
  await a.record('interrupted-inflight-delivery', async () => {
    a.probe('scan-recovery', 'send');
    await a.until(() => {
      a.probe('scan-recovery', 'inflight');
      return true;
    });
    a.docker(['stop', '--timeout', '15', a.container('worker')]);
    await freshMoto();
    a.probe('scan-recovery', 'empty');
    cli();
    cli();
    a.probe('pending-recovery', 'assert-pending');
    return {
      actualWorkerReceivedButDidNotAcknowledge: true,
      interruptionBeforeEvidence: true,
      missingEvidenceNeverPublished: true,
    };
  });
  await a.record('persisted-evidence-and-duplicate-recovery', async () => {
    const id = a.node(
      "console.log(JSON.parse(require('fs').readFileSync('/tmp/untagged-file.json')).id)",
    );
    a.probe('pending-recovery', 'load-pending', id);
    a.probe('pending-recovery', 'tag-only');
    await a.until(() => {
      a.probe('pending-recovery', 'recovered');
      return true;
    });
    a.probe('scan-recovery', 'remember');
    a.probe('scan-recovery', 'duplicate');
    await a.until(() => {
      a.probe('scan-recovery', 'bound');
      return true;
    });
    cli();
    cli();
    a.probe('scan-recovery', 'bound');
    return {
      originalVersionRecoveredFromExplicitSimulatedEvidence: true,
      duplicateEventIdempotent: true,
      canonicalTimestampUnchanged: true,
      realMalwareScan: false,
    };
  });
  await a.record('missing-evidence-bounded-timeout', async () => {
    a.probe('pending-recovery', 'create-untagged');
    a.probe('pending-recovery', 'assert-pending');
    a.probe('pending-recovery', 'expire-untagged');
    await a.until(() => {
      a.probe('pending-recovery', 'assert-expired');
      return true;
    });
    return {
      actualWorkerTimeout: true,
      syntheticDeadlineAdvanced: true,
      noInfiniteRetryOrFabricatedVerdict: true,
    };
  });
  a.docker([
    'cp',
    `${a.container('readiness')}:/tmp/http-state.json`,
    a.path.join(a.directory, 'http-state.json'),
  ]);
  console.log(
    'Pending processing, queue loss, interruption, duplicates and timeout: PASS.',
  );
}
void run().catch((error) => {
  console.error(
    JSON.stringify({
      signal: 'PROCESSING_TEST_FAILED',
      code: error.code || error.name,
    }),
  );
  process.exitCode = 1;
});
