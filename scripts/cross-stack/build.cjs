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
      ...require('./linux-guard.cjs').guardContainerArgs(),
      '--network',
      'none',
      '--mount',
      `type=bind,source=${state.directory}/verification,target=/verification,readonly`,
      `${state.project}:backend`,
      'node',
      '--test',
      ...require('./linux-guard.cjs').guardFiles(),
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
