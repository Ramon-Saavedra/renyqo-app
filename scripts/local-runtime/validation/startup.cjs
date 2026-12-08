const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const c = require('./context.cjs');
const { location } = require('../startup-lock.cjs');
const lock = location(c.config.LOCAL_DB_VOLUME);
const cli = ['scripts/local-runtime/cli.cjs', 'up', c.profile];
const ids = () =>
  c
    .docker([
      'ps',
      '-aq',
      '--filter',
      `label=com.docker.compose.project=${c.config.LOCAL_PROJECT}`,
    ])
    .split('\n')
    .sort();
async function until(predicate, timeout = 140000) {
  const end = Date.now() + timeout;
  while (!predicate()) {
    if (Date.now() > end) throw new Error('Startup test timed out');
    await delay(20);
  }
}
async function run() {
  const out = c.fs.openSync(
    c.path.join(c.directory, 'startup.log'),
    'wx',
    0o600,
  );
  const first = spawn(
    process.execPath,
    [
      '--require',
      './scripts/local-runtime/validation/startup-interrupt.cjs',
      ...cli,
    ],
    {
      cwd: c.root,
      env: {
        ...process.env,
        RUNTIME_LOCK_TEST_VOLUME: c.config.LOCAL_DB_VOLUME,
        RUNTIME_LOCK_TEST_HOLD_MS: '1000',
      },
      stdio: ['ignore', out, out],
      windowsHide: true,
    },
  );
  const firstExit = once(first, 'exit');
  try {
    await until(() => c.fs.existsSync(lock));
    const second = spawnSync(process.execPath, cli, {
      cwd: c.root,
      encoding: 'utf8',
    });
    assert.equal(second.status, 1);
    assert(second.stderr.includes('RUNTIME_STARTUP_LOCKED'));
    const [status] = await firstExit;
    assert.equal(status, 0);
  } finally {
    c.fs.closeSync(out);
  }
  const originalIds = ids();
  assert.equal(
    spawnSync(process.execPath, cli, { cwd: c.root, stdio: 'ignore' }).status,
    0,
  );
  assert.deepEqual(ids(), originalIds);
  const file = c.path.join(c.directory, 'compose.env');
  const original = c.fs.readFileSync(file);
  try {
    c.fs.writeFileSync(
      file,
      original
        .toString()
        .replace(/^LOCAL_MOTO_PORT=.*$/m, 'LOCAL_MOTO_PORT="invalid-port"'),
    );
    assert.notEqual(
      spawnSync(process.execPath, cli, { cwd: c.root, stdio: 'ignore' }).status,
      0,
    );
    assert(!c.fs.existsSync(lock));
    assert.deepEqual(ids(), originalIds);
  } finally {
    c.fs.writeFileSync(file, original);
  }
  const interrupted = spawn(
    process.execPath,
    [
      '--require',
      './scripts/local-runtime/validation/startup-interrupt.cjs',
      ...cli,
    ],
    {
      cwd: c.root,
      env: {
        ...process.env,
        RUNTIME_LOCK_TEST_VOLUME: c.config.LOCAL_DB_VOLUME,
        RUNTIME_LOCK_TEST_INTERRUPT_INFLIGHT: 'true',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );
  let output = '';
  interrupted.stdout.on('data', (data) => {
    output += data;
  });
  try {
    await until(() => /compose-started-pid=\d+/.test(output));
    const composePID = Number(output.match(/compose-started-pid=(\d+)/)[1]);
    process.kill(composePID, 0); // Prove the actual Compose child was alive.
    const exit = once(interrupted, 'exit');
    interrupted.kill();
    await exit;
    assert(c.fs.existsSync(lock));
    assert.equal(
      spawnSync(process.execPath, cli, { cwd: c.root, stdio: 'ignore' }).status,
      1,
    );
    await until(() => {
      try {
        process.kill(composePID, 0);
        return false;
      } catch (error) {
        if (error.code !== 'ESRCH') throw error;
        return true;
      }
    }, 30000); // Never reclaim while orphaned Compose could still be converging.
    assert.equal(
      spawnSync(
        process.execPath,
        [
          'scripts/local-runtime/cli.cjs',
          'unlock',
          c.profile,
          '--confirm-idle',
        ],
        { cwd: c.root, stdio: 'ignore' },
      ).status,
      0,
    );
    assert(!c.fs.existsSync(lock));
    assert.equal(
      spawnSync(process.execPath, cli, { cwd: c.root, stdio: 'ignore' }).status,
      0,
    );
    assert.deepEqual(ids(), originalIds);
  } finally {
    if (interrupted.exitCode === null && interrupted.signalCode === null)
      interrupted.kill();
  }
  c.save('startup-results', {
    concurrentCLIExcluded: true,
    completeComposeOperationLocked: true,
    repeatedStartupSameContainers: true,
    failedStartupReleasesLock: true,
    interruptedBeforeReleaseFailsClosed: true,
    actualComposeProcessAliveAtInterruption: true,
    orphanComposeExitConfirmedBeforeUnlock: true,
    explicitDeadOwnerRecovery: true,
    arbitraryExternalDockerAdminsProtected: false,
  });
  console.log('Concurrent, repeated, failed and interrupted startup: PASS.');
}
void run().catch((error) => {
  console.error(
    JSON.stringify({
      signal: 'STARTUP_TEST_FAILED',
      code: error.code || error.name,
    }),
  );
  process.exitCode = 1;
});
