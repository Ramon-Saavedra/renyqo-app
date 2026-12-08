// Test-only preload: deterministically overlap two callers, or interrupt a CLI
// while its real Compose child is alive. Never included in production images.
const fs = require('node:fs');
const path = require('node:path');
const { location } = require('../startup-lock.cjs');
const lock = location(process.env.RUNTIME_LOCK_TEST_VOLUME);
if (process.env.RUNTIME_LOCK_TEST_INTERRUPT_INFLIGHT === 'true') {
  const childProcess = require('node:child_process');
  const execute = childProcess.execFileSync;
  childProcess.execFileSync = function (command, args, options) {
    if (command === 'docker' && args[0] === 'compose' && args.includes('up')) {
      const child = childProcess.spawn(command, args, {
        ...options,
        stdio: 'ignore',
        windowsHide: true,
      });
      process.stdout.write(`compose-started-pid=${child.pid}\n`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
    }
    return execute.call(this, command, args, options);
  };
}
const unlink = fs.unlinkSync;
fs.unlinkSync = function (file, ...args) {
  if (path.dirname(String(file)) === lock) {
    process.stdout.write('startup-converged-before-unlock\n');
    Atomics.wait(
      new Int32Array(new SharedArrayBuffer(4)),
      0,
      0,
      Number(process.env.RUNTIME_LOCK_TEST_HOLD_MS) || Infinity,
    );
  }
  return unlink.call(this, file, ...args);
};
