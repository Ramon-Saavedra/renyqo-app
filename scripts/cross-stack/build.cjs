const path = require('node:path');
async function build(state, { docker, phase, save }) {
  await phase('builds', async () => {
    const d = state.directory,
      p = path.join(d, 'private');
    const owner = [
      '--label',
      'io.renyqo.project=renyqo-app',
      '--label',
      'io.renyqo.purpose=cross-stack',
      '--label',
      `io.renyqo.run=${state.project}`,
      '--label',
      'io.renyqo.disposable=true',
    ];
    await docker(
      [
        'build',
        ...owner,
        '--target',
        'production',
        '-t',
        `${state.project}:backend`,
        path.join(d, 'backend'),
      ],
      'backend-build',
    );
    await docker(
      [
        'build',
        ...owner,
        '--target',
        'migrate',
        '-t',
        `${state.project}:migration`,
        path.join(d, 'backend'),
      ],
      'migration-build',
    );
    await docker(
      [
        'build',
        ...owner,
        '-f',
        path.join(p, 'Dockerfile.frontend'),
        '-t',
        `${state.project}:frontend`,
        path.join(d, 'frontend'),
      ],
      'frontend-build',
    );
    await docker(
      [
        'build',
        ...owner,
        '-t',
        `${state.project}:runner`,
        path.join(d, 'suite'),
      ],
      'runner-build',
    );
  });
  const labels = [
    '--label',
    'io.renyqo.project=renyqo-app',
    '--label',
    'io.renyqo.purpose=cross-stack',
    '--label',
    `io.renyqo.run=${state.project}`,
    '--label',
    'io.renyqo.disposable=true',
  ];
  await phase('linux-guard-tests', async () => {
    const helper = await docker([
      'create',
      '--name',
      `${state.project}-linux-checks`,
      ...labels,
      '--network',
      'none',
      '--mount',
      `type=bind,source=${state.directory}/verification,target=/verification,readonly`,
      `${state.project}:backend`,
      'node',
      '--test',
      '/verification/scripts/cross-stack/resources.test.cjs',
      '/verification/scripts/cross-stack/manifest.test.cjs',
      '/verification/scripts/cross-stack/shutdown.test.cjs',
      '/verification/scripts/cross-stack/gateway.test.cjs',
      '/verification/scripts/cross-stack/suite-registry.test.cjs',
      '/verification/scripts/cross-stack/rental-shutdown.test.cjs',
      '/verification/scripts/cross-stack/coverage.test.cjs',
      '/verification/scripts/cross-stack/rental-event-evidence.test.cjs',
      '/verification/scripts/cross-stack/phase3a-observer.test.cjs',
      '/verification/scripts/cross-stack/phase3b-observer.test.cjs',
      '/verification/scripts/cross-stack/realtime-admission.test.cjs',
      '/verification/scripts/cross-stack/client-networks.test.cjs',
      '/verification/scripts/cross-stack/client-proxy.test.cjs',
      '/verification/scripts/cross-stack/execution-source.test.cjs',
      '/verification/scripts/cross-stack/execution-preflight.test.cjs',
      '/verification/scripts/cross-stack/overlay-preflight.test.cjs',
      '/verification/scripts/cross-stack/runner-node.test.cjs',
      '/verification/scripts/cross-stack/source-overlay.test.cjs',
    ]);
    await docker(['start', '-a', helper.output.trim()], 'linux-tests');
    state.linuxGuardTestsPassed = true;
    save();
  });
  for (const suffix of ['data', 'documents'])
    await docker(['volume', 'create', ...labels, `${state.project}-${suffix}`]);
  await phase('certificates', async () => {
    const p = path.join(state.directory, 'private');
    const helper = await docker([
      'create',
      '--name',
      `${state.project}-certificates`,
      ...labels,
      '--network',
      'none',
      '--mount',
      `type=bind,source=${p}/certs,target=/certs`,
      '--mount',
      `type=bind,source=${p}/certificates.py,target=/generate.py,readonly`,
      '--entrypoint',
      'python',
      'motoserver/moto:5.1.18@sha256:c99ea4ab0881e1d95af5601c2cd42ef4dac15eefdf6597532c59d9631068818a',
      '/generate.py',
      '--dns-name',
      'cross-stack.test',
    ]);
    state.certificateContainer = helper.output.trim();
    save();
    await docker(['start', '-a', state.certificateContainer], 'certificates');
  });
}
module.exports = { build };
