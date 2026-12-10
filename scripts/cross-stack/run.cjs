const fs = require('node:fs');
const path = require('node:path');
const { command, cancel } = require('./process.cjs');
const { root, prepare, treeHash } = require('./prepare.cjs');
const { inventory, assertOwned } = require('./resources.cjs');
const { assessShutdown } = require('./shutdown.cjs');
const options = Object.fromEntries(
  process.argv
    .slice(3)
    .map((value, i, all) =>
      value.startsWith('--') ? [value.slice(2), all[i + 1]] : null,
    )
    .filter(Boolean),
);
const action = process.argv[2];
let state;
let stopping = false;
let cancelProbeReady;
function save() {
  fs.writeFileSync(
    path.join(state.directory, 'manifest.json'),
    JSON.stringify(state, null, 2),
  );
  fs.writeFileSync(
    path.join(state.directory, 'evidence/run.json'),
    JSON.stringify(state, null, 2),
  );
}
function composeArgs() {
  const p = path.join(state.directory, 'private');
  return [
    'compose',
    '--project-name',
    state.project,
    '--env-file',
    path.join(p, 'compose.env'),
    '-f',
    path.join(p, 'runtime.yml'),
    '-f',
    state.activeOverlay || path.join(p, 'compose.yml'),
  ];
}
async function docker(args, name = 'operations', cleanup = false) {
  return command('docker', args, {
    cwd: root,
    log: path.join(state.directory, 'private/logs', name + '.log'),
    cleanup,
  });
}
async function compose(args, name, cleanup = false) {
  return docker([...composeArgs(), ...args], name, cleanup);
}
async function validateConfiguration() {
  const config = JSON.parse(
    (await compose(['config', '--format', 'json'], 'compose-config')).output,
  );
  if (
    Object.values(config.services).some(
      (s) =>
        s.ports?.length ||
        s.privileged ||
        s.network_mode ||
        s.volumes?.some(
          (v) =>
            v.type === 'bind' &&
            !path
              .resolve(v.source)
              .startsWith(path.resolve(state.directory) + path.sep),
        ),
    )
  )
    throw new Error('COMPOSE_ISOLATION_REFUSED');
  for (const [service, definition] of Object.entries(config.services)) {
    if (
      !/^migration$|^fixture(?:-r[0-9]+)?$/.test(service) &&
      definition.environment?.MIGRATION_DATABASE_URL
    )
      throw new Error('RUNTIME_ADMIN_CREDENTIAL_REFUSED');
  }
}
async function checkpoint(name) {
  const data = await inventory(state.project);
  assertOwned(data, state.project, state.directory);
  const previous = path.join(
    state.directory,
    'evidence',
    `resources-${name}.json`,
  );
  if (fs.existsSync(previous))
    fs.copyFileSync(
      previous,
      path.join(
        state.directory,
        'evidence',
        `resources-${name}-${Date.now()}.json`,
      ),
    );
  fs.writeFileSync(
    path.join(state.directory, 'evidence', `resources-${name}.json`),
    JSON.stringify(data, null, 2),
  );
  return data;
}
async function stop() {
  if (stopping) return;
  stopping = true;
  state.shutdownVerified = false;
  save();
  const before = await checkpoint('before-stop');
  const began = Date.now();
  await compose(['stop', '--timeout', '15'], 'shutdown', true);
  const data = await checkpoint('stopped');
  const events = {};
  for (const container of data.containers.filter(
    (c) => c.labels?.['com.docker.compose.service'] === 'gateway',
  )) {
    const logs = await docker(
      ['logs', '--since', container.startedAt, container.id],
      'gateway-shutdown',
      true,
    );
    events[container.id] = logs.output.split('\n').flatMap((line) => {
      try {
        const event = JSON.parse(line);
        return /^GATEWAY_DRAIN_/.test(event.signal) ? [event] : [];
      } catch {
        return [];
      }
    });
  }
  const report =
    state.suite === 'rental'
      ? require('./rental-shutdown.cjs').assessRentalShutdown(
          state,
          before,
          data,
          Date.now() - began,
          events,
        )
      : assessShutdown(before, data, Date.now() - began, events);
  const output = JSON.stringify(report, null, 2);
  fs.writeFileSync(
    path.join(state.directory, 'evidence', `shutdown-${Date.now()}.json`),
    output,
  );
  fs.writeFileSync(
    path.join(state.directory, 'evidence/shutdown-latest.json'),
    output,
  );
  state.shutdownVerified =
    state.suite === 'rental' ? report.currentAttemptVerified : report.passed;
  save();
  if (!state.shutdownVerified) throw new Error('SHUTDOWN_NOT_GRACEFUL');
}
function requestCancellation() {
  if (state) {
    state.cancelled = true;
    save();
  }
  cancel();
  cancelProbeReady?.();
}
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, requestCancellation);
if (options['control-stdin']) {
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (input) => {
    if (input.trim() === 'cancel') requestCancellation();
  });
}
async function phase(name, fn) {
  const start = Date.now();
  console.log(`Cross-Stack: ${name}`);
  let passed = false;
  try {
    await fn();
    passed = true;
  } finally {
    state.phases.push({ name, durationMs: Date.now() - start, passed });
    save();
  }
}
async function start() {
  await phase('dependencies', () =>
    compose(
      [
        'up',
        '--no-recreate',
        '-d',
        '--wait',
        '--wait-timeout',
        '90',
        'db',
        'moto',
        'storage',
      ],
      'dependencies',
    ),
  );
  await phase('migrations', () =>
    compose(
      [
        'up',
        '--no-recreate',
        '--abort-on-container-exit',
        '--exit-code-from',
        'migration',
        'migration',
      ],
      'migration',
    ),
  );
  await phase('fixtures', () =>
    compose(
      [
        'up',
        '--no-recreate',
        '--abort-on-container-exit',
        '--exit-code-from',
        state.jobs?.fixture || 'fixture',
        state.jobs?.fixture || 'fixture',
      ],
      'fixture',
    ),
  );
  if (options['fail-after-fixture'])
    throw new Error('INJECTED_STARTUP_FAILURE');
  await phase('services', () =>
    compose(
      [
        'up',
        '--no-recreate',
        '-d',
        '--wait',
        '--wait-timeout',
        '150',
        'readiness',
        'worker',
        'api',
        'frontend',
        'gateway',
      ],
      'services',
    ),
  );
  await checkpoint('ready');
  const ids = (await inventory(state.project)).containers
    .filter((c) => c.running)
    .map((c) => c.id);
  if (ids.length) {
    const stats = await docker(
      ['stats', '--no-stream', '--format', '{{json .}}', ...ids],
      'metrics',
    );
    const previous = path.join(
      state.directory,
      'evidence/resource-sample.json',
    );
    if (fs.existsSync(previous))
      fs.copyFileSync(
        previous,
        path.join(
          state.directory,
          'evidence',
          `resource-sample-${Date.now()}.json`,
        ),
      );
    fs.writeFileSync(
      path.join(state.directory, 'evidence/resource-sample.json'),
      JSON.stringify(
        stats.output
          .trim()
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line)),
        null,
        2,
      ),
    );
  }
  state.status = 'ready';
  save();
  if (options['fail-after-services'])
    throw new Error('INJECTED_STARTUP_FAILURE');
}
async function browser() {
  const acceptance = path.join(state.directory, 'evidence/acceptance.json');
  if (fs.existsSync(acceptance))
    fs.copyFileSync(
      acceptance,
      path.join(state.directory, 'evidence', `acceptance-${Date.now()}.json`),
    );
  fs.writeFileSync(
    acceptance,
    JSON.stringify({
      mode: 'execution',
      passed: false,
      stage: 'runner-starting',
    }),
  );
  await phase('browser', () =>
    state.suite === 'rental'
      ? require('./rental-runner.cjs').rentalRunner(state, compose, docker)
      : compose(
          [
            'up',
            '--no-recreate',
            '--abort-on-container-exit',
            '--exit-code-from',
            state.jobs?.runner || 'runner',
            state.jobs?.runner || 'runner',
          ],
          'browser',
        ),
  );
  const report = JSON.parse(
    fs.readFileSync(path.join(state.directory, 'evidence/acceptance.json')),
  );
  if (!report.passed || report.mode !== 'execution')
    throw new Error('ACCEPTANCE_MANIFEST_FAILED');
  state.status = 'passed';
  save();
}
async function main() {
  if (
    ![
      'run',
      'resume',
      'revise',
      'stop',
      'cancel-probe',
      'gateway-probe',
    ].includes(action) ||
    !options.id
  )
    throw new Error(
      'Usage: run.cjs run --id <unique-id> --backend-sha <40hex> --frontend-sha <40hex> --frontend-repo <path>; or resume/stop/cancel-probe --id <id>',
    );
  const parent = path.join(root, '.tmp/cross-stack');
  fs.mkdirSync(parent, { recursive: true });
  if (action === 'run') {
    // Baseline must precede allocation, including helper containers and images.
    const baseline = await inventory();
    const project = `renyqo-cross-${options.id}`;
    if (
      [
        ...baseline.containers,
        ...baseline.volumes,
        ...baseline.networks,
        ...baseline.images,
      ].some(
        (r) =>
          (r.labels || r.Labels)?.['io.renyqo.run'] === project ||
          (r.name || r.Name || '').replace(/^\//, '').startsWith(project),
      )
    )
      throw new Error('EXISTING_RUN_RESOURCES_REFUSED');
    state = prepare(
      options.id,
      options['backend-sha'],
      options['frontend-sha'],
      path.resolve(options['frontend-repo']),
      options.suite,
    );
    fs.writeFileSync(
      path.join(state.directory, 'evidence/baseline.json'),
      JSON.stringify(baseline, null, 2),
    );
    await validateConfiguration();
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
      ]);
      await docker(['start', '-a', helper.output.trim()], 'linux-tests');
      state.linuxGuardTestsPassed = true;
      save();
    });
    for (const suffix of ['data', 'documents'])
      await docker([
        'volume',
        'create',
        ...labels,
        `${state.project}-${suffix}`,
      ]);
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
  } else {
    if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(options.id))
      throw new Error('INVALID_RUN_ID');
    state = JSON.parse(
      fs.readFileSync(path.join(parent, options.id, 'manifest.json')),
    );
    if (
      path.resolve(state.directory) !== path.join(parent, options.id) ||
      state.project !== `renyqo-cross-${options.id}`
    )
      throw new Error('MANIFEST_PATH_REFUSED');
    await checkpoint('resume');
    await validateConfiguration();
  }
  state.controllerHash = treeHash(__dirname);
  if (action !== 'stop') {
    delete state.cancelled;
    delete state.failure;
    state.shutdownVerified = false;
  }
  save();
  if (action === 'revise') {
    const revision = require('./revise.cjs').revise(
      state,
      await checkpoint('before-revision'),
    );
    save();
    await validateConfiguration();
    await docker(
      [
        'build',
        '--label',
        `io.renyqo.run=${state.project}`,
        '--label',
        'io.renyqo.project=renyqo-app',
        '--label',
        'io.renyqo.purpose=cross-stack',
        '--label',
        'io.renyqo.disposable=true',
        '-t',
        revision.runnerImage,
        path.join(revision.directory, 'suite'),
      ],
      'runner-revision-build',
    );
    await phase('revision-linux-guard-tests', async () => {
      const helper = await docker([
        'create',
        '--name',
        `${state.project}-checks-r${revision.revision}`,
        '--label',
        `io.renyqo.run=${state.project}`,
        '--label',
        'io.renyqo.project=renyqo-app',
        '--label',
        'io.renyqo.purpose=cross-stack',
        '--label',
        'io.renyqo.disposable=true',
        '--network',
        'none',
        '--mount',
        `type=bind,source=${revision.directory}/verification,target=/verification,readonly`,
        `${state.project}:backend`,
        'node',
        '--test',
        ...[
          'resources',
          'manifest',
          'shutdown',
          'gateway',
          'rental-shutdown',
          'coverage',
          'rental-event-evidence',
        ].map((name) => `/verification/scripts/cross-stack/${name}.test.cjs`),
      ]);
      await docker(
        ['start', '-a', helper.output.trim()],
        'revision-linux-tests',
      );
    });
    // Versioned jobs preserve old containers and their immutable inputs.
  }
  if (action === 'stop') return stop();
  if (action === 'gateway-probe') {
    await start();
    const ready = path.join(
      state.directory,
      'evidence/gateway-live-ready.json',
    );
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
  if (action === 'cancel-probe') {
    await start();
    await new Promise((resolve) => {
      cancelProbeReady = resolve;
      console.log('CROSS_CANCEL_PROBE_READY');
    });
    state.status = 'cancelled';
    save();
    return;
  }
  await start();
  await browser();
}
main()
  .catch((error) => {
    if (state) {
      state.status = state.cancelled ? 'cancelled' : 'failed';
      state.failure = {
        code: error.message,
        program: error.program,
        exitCode: error.exitCode,
      };
      save();
    }
    console.error(
      JSON.stringify({
        signal: 'CROSS_STACK_FAILED',
        code: error.message,
        program: error.program,
        exitCode: error.exitCode,
      }),
    );
    process.exitCode = 1;
  })
  .finally(async () => {
    if (options['control-stdin']) process.stdin.destroy();
    if (!state) return;
    try {
      await stop();
    } catch (error) {
      console.error(
        JSON.stringify({
          signal: 'CROSS_SHUTDOWN_FAILED',
          code: error.message,
        }),
      );
      process.exitCode = 1;
    }
  });
