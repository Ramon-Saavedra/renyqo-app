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
    state.suite !== 'infrastructure'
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
    state.suite !== 'infrastructure'
      ? report.currentAttemptVerified
      : report.passed;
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
        ...require('./client-networks.cjs').serviceNames(state.suite),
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
    state.suite !== 'infrastructure'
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
      options['backend-overlay'],
      options['network-subnet'],
    );
    fs.writeFileSync(
      path.join(state.directory, 'evidence/baseline.json'),
      JSON.stringify(baseline, null, 2),
    );
    await validateConfiguration();
    await require('./build.cjs').build(state, { docker, phase, save });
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
          'suite-registry',
          'phase3a-observer',
          'phase3b-observer',
          'realtime-admission',
          'source-overlay',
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
  if (action === 'gateway-probe')
    return require('./gateway-probe.cjs').probe(state, {
      start,
      compose,
      docker,
      save,
    });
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
