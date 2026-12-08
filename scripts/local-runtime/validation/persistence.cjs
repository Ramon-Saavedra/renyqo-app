const assert = require('node:assert/strict');
const a = require('./actions.cjs');
module.exports = async function persistence() {
  const before = JSON.parse(
    a.fs.readFileSync(a.path.join(a.directory, 'storage-before.json')),
  );
  a.assertCurrentImage();
  a.install();
  await a.record('complete-production-image', () =>
    JSON.parse(
      a.docker(['exec', '-i', a.container('api'), 'node'], {
        input: a.fs.readFileSync(
          a.path.join(
            a.root,
            'scripts/local-runtime/validation/image-check.cjs',
          ),
        ),
      }),
    ),
  );
  // Container replacement is a separately approved operator action. This
  // reusable check does not assume Compose settings have changed since capture.
  await a.record('durable-version-snapshot', () => {
    assert.deepEqual(a.probe('storage-snapshot'), before);
    return {
      exactCanonicalAndHistoricalVersions: true,
      bytesMetadataAndEncryptionPreserved: true,
    };
  });
  await a.record('hardened-http-baseline', () => {
    a.probe('http-dependencies', 'sessions');
    return a.probe('http-dependencies', 'healthy');
  });
  await a.record('repeated-startup', () => {
    const ids = a
      .docker([
        'ps',
        '-aq',
        '--filter',
        `label=io.renyqo.run=${a.config.LOCAL_PROJECT}`,
      ])
      .split('\n')
      .sort();
    a.compose(
      'up',
      '-d',
      '--wait',
      '--wait-timeout',
      '120',
      'readiness',
      'worker',
      'api',
    );
    assert.deepEqual(
      a
        .docker([
          'ps',
          '-aq',
          '--filter',
          `label=io.renyqo.run=${a.config.LOCAL_PROJECT}`,
        ])
        .split('\n')
        .sort(),
      ids,
    );
    assert.deepEqual(a.probe('storage-snapshot'), before);
    return { sameContainers: true, versionBindingsAndDataPreserved: true };
  });
  await a.record('storage-restart', async () => {
    const started = Date.now();
    a.docker(['restart', a.container('storage')]);
    await a.until(() => {
      const state = a.serviceState();
      return state.ready && state.verifiedAt > started;
    });
    assert.deepEqual(a.probe('storage-snapshot'), before);
    return a.probe('http-dependencies', 'healthy');
  });
  return before;
};
