const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { assertOwned } = require('./resources.cjs');
const project = 'renyqo-cross-unit';
const directory = path.resolve('.tmp/cross-stack/unit');
const labels = {
  'io.renyqo.project': 'renyqo-app',
  'io.renyqo.run': project,
  'io.renyqo.purpose': 'cross-stack',
  'io.renyqo.disposable': 'true',
};
function fixture() {
  return {
    containers: [
      {
        id: 'one',
        labels,
        mounts: [
          {
            Type: 'bind',
            Source: directory + '/private/certs/ca.crt',
            Destination: '/certs/ca.crt',
          },
          { Type: 'volume', Name: 'data' },
        ],
        ports: {},
      },
    ],
    volumes: [{ Name: 'data', Labels: labels }],
    networks: [{ labels, internal: true, containers: { one: {} } }],
  };
}
test('accepts exclusively labelled run-owned resources', () =>
  assert.doesNotThrow(() => assertOwned(fixture(), project, directory)));
for (const [name, change] of [
  [
    'development labels',
    (d) => {
      d.volumes[0].Labels = { ...labels, 'io.renyqo.disposable': 'false' };
    },
  ],
  [
    'published ports',
    (d) => {
      d.containers[0].ports = {
        '3000/tcp': [{ HostIp: '', HostPort: '3000' }],
      };
    },
  ],
  [
    'development bind',
    (d) => {
      d.containers[0].mounts[0].Source = path.resolve(
        '.local-runtime/development/certs/ca.crt',
      );
    },
  ],
  [
    'prefix collision',
    (d) => {
      d.containers[0].mounts[0].Source = directory + '-foreign/key';
    },
  ],
  [
    'foreign volume',
    (d) => {
      d.containers[0].mounts[1].Name = 'renyqo-app_postgres_data';
    },
  ],
  [
    'Docker socket',
    (d) => {
      d.containers[0].mounts[0].Destination = '/var/run/docker.sock';
    },
  ],
  [
    'egress network',
    (d) => {
      d.networks[0].internal = false;
    },
  ],
  [
    'foreign network consumer',
    (d) => {
      d.networks[0].containers.other = {};
    },
  ],
])
  test(`rejects ${name}`, () => {
    const data = fixture();
    change(data);
    assert.throws(() => assertOwned(data, project, directory));
  });
