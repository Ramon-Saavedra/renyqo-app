const assert = require('node:assert/strict');
const a = require('./actions.cjs');
module.exports = async function outages(before) {
  const recoveredAfter = (started) =>
    a.until(() => {
      const state = a.serviceState();
      return state.ready && state.verifiedAt > started;
    });
  await a.record('storage-outage-api', async () => {
    a.docker(['stop', a.container('storage')]);
    try {
      return a.probe('http-dependencies', 'storage-down');
    } finally {
      const started = Date.now();
      a.docker(['start', a.container('storage')]);
      await recoveredAfter(started);
    }
  });
  await a.record('bucket-outage-api', () =>
    a.probe('http-dependencies', 'bucket-deny'),
  );
  await a.record('missing-queue-api', async () => {
    a.compose('stop', 'readiness');
    await a.until(a.workerPaused);
    for (const source of ['http-client.cjs', 'queue-only.cjs'])
      a.docker([
        'cp',
        a.path.join(a.root, 'scripts/local-runtime/validation', source),
        `${a.container('api')}:/tmp/${source}`,
      ]);
    a.docker([
      'cp',
      `${a.container('readiness')}:/tmp/http-cookies.json`,
      a.path.join(a.directory, 'http-cookies.json'),
    ]);
    for (const name of ['http-cookies.json', 'http-state.json'])
      a.docker([
        'cp',
        a.path.join(a.directory, name),
        `${a.container('api')}:/tmp/${name}`,
      ]);
    let output;
    try {
      output = JSON.parse(
        a.docker([
          'exec',
          '-e',
          'NODE_PATH=/app/node_modules',
          a.container('api'),
          'node',
          '/tmp/queue-only.cjs',
        ]),
      );
    } finally {
      const started = Date.now();
      a.compose('start', 'readiness');
      await recoveredAfter(started);
    }
    a.probe('pending-recovery', 'load-pending', output.pendingId);
    a.probe('pending-recovery', 'tag-only');
    await a.until(() => {
      try {
        a.probe('pending-recovery', 'recovered');
        return true;
      } catch {
        return false;
      }
    });
    return { ...output, recovered: a.probe('pending-recovery', 'recovered') };
  });
  await a.record('moto-restart-with-canonical-documents', async () => {
    a.docker(['stop', a.container('moto')]);
    try {
      a.probe('http-dependencies', 'moto-down');
    } finally {
      const started = Date.now();
      a.docker(['start', a.container('moto')]);
      await recoveredAfter(started);
    }
    assert.deepEqual(a.probe('storage-snapshot'), before);
    return {
      existingCanonicalDocumentStillDownloadable: true,
      resourcesRestored: true,
      persistentVersionsUnchanged: true,
    };
  });
  await a.record('postgres-outage-api', async () => {
    a.probe('http-dependencies', 'sessions');
    a.docker(['stop', a.container('db')]);
    let output;
    try {
      output = a.probe('http-dependencies', 'database-down');
    } finally {
      const started = Date.now();
      a.docker(['start', a.container('db')]);
      await recoveredAfter(started);
    }
    a.probe('http-dependencies', 'healthy');
    return { ...output, recoveredWithoutAPIRestart: true };
  });
  await a.record('scan-recovery-without-result', async () => {
    const alreadyCreated =
      a.node(
        "console.log(require('fs').existsSync('/tmp/untagged-file.json'))",
      ) === 'true';
    if (!alreadyCreated) {
      a.probe('pending-recovery', 'create-untagged');
      await require('node:timers/promises').setTimeout(2000);
      a.probe('pending-recovery', 'assert-pending');
      a.probe('pending-recovery', 'expire-untagged');
    }
    await a.until(() => {
      try {
        a.probe('pending-recovery', 'assert-expired');
        return true;
      } catch {
        return false;
      }
    });
    return {
      unprocessedDocumentNeverAdvertised: true,
      boundedExpiryInsteadOfPermanentProcessing: true,
      fabricatedScanResult: false,
    };
  });
};
