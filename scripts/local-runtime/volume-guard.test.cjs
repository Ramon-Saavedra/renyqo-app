const { test: nodeTest } = require('node:test');
const assert = require('node:assert/strict');
const { assertVolumeAvailable } = require('./volume-guard.cjs');

function dockerFor(containers) {
  return (_binary, args) =>
    args[0] === 'ps'
      ? containers.map((_, i) => `container-${i}`).join('\n')
      : JSON.stringify(
          containers.map((labels) => ({ Config: { Labels: labels } })),
        );
}
nodeTest(
  'occupied volumes with foreign, missing or misleading ownership are refused',
  () => {
    for (const labels of [
      null,
      {},
      { 'com.docker.compose.project': 'foreign' },
      {
        'com.docker.compose.project': 'intended',
        'com.docker.compose.service': 'other',
      },
    ]) {
      assert.throws(
        () =>
          assertVolumeAvailable(
            'synthetic-volume',
            'intended',
            dockerFor([labels]),
          ),
        /DATABASE_VOLUME_ALREADY_IN_USE/,
      );
    }
  },
);
nodeTest(
  'stopped volume adoption and repeated startup of the single intended database are allowed',
  () => {
    assert.doesNotThrow(() =>
      assertVolumeAvailable('synthetic-volume', 'intended', dockerFor([])),
    );
    const owner = {
      'com.docker.compose.project': 'intended',
      'com.docker.compose.service': 'db',
    };
    assert.doesNotThrow(() =>
      assertVolumeAvailable('synthetic-volume', 'intended', dockerFor([owner])),
    );
    assert.throws(
      () =>
        assertVolumeAvailable(
          'synthetic-volume',
          'intended',
          dockerFor([owner, owner]),
        ),
      /DATABASE_VOLUME_ALREADY_IN_USE/,
    );
  },
);
