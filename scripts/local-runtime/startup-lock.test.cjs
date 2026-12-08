const { test: nodeTest } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { acquire, withLock, unlock } = require('./startup-lock.cjs');

nodeTest(
  'lock spans complete operation and releases on failed startup; live owner cannot be reclaimed',
  () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'renyqo-lock-test-'),
    );
    try {
      assert.throws(
        () =>
          withLock(
            'volume',
            () => {
              assert.throws(
                () => acquire('volume', directory),
                /RUNTIME_STARTUP_LOCKED/,
              );
              assert.throws(
                () => unlock('volume', true, directory),
                /LOCK_OWNER_STILL_RUNNING/,
              );
              throw new Error('Compose failed');
            },
            directory,
          ),
        /Compose failed/,
      );
      withLock('volume', () => {}, directory);
    } finally {
      fs.rmSync(directory, { recursive: true });
    }
  },
);

nodeTest(
  'two processes cannot acquire one volume; interrupted owner leaves a fail-closed recoverable lock',
  async () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'renyqo-lock-test-'),
    );
    const child = spawn(
      process.execPath,
      [
        '-e',
        `require(${JSON.stringify(require.resolve('./startup-lock.cjs'))}).acquire('volume',process.argv[1]);console.log('locked');setInterval(()=>{},1000)`,
        directory,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    );
    try {
      await once(child.stdout, 'data');
      assert.throws(
        () => acquire('volume', directory),
        /RUNTIME_STARTUP_LOCKED/,
      );
      const exited = once(child, 'exit');
      child.kill();
      await exited;
      assert.throws(
        () => acquire('volume', directory),
        /RUNTIME_STARTUP_LOCKED/,
      );
      assert.throws(
        () => unlock('volume', false, directory),
        /CONFIRM_NO_ORPHAN/,
      );
      unlock('volume', true, directory);
      withLock('volume', () => {}, directory);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      fs.rmSync(directory, { recursive: true });
    }
  },
);
