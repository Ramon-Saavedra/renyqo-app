const { spawn } = require('node:child_process');
const fs = require('node:fs');
let active;
let cancelled = false;
function cancel() {
  cancelled = true;
  active?.kill('SIGTERM');
}
function resetCancellation() {
  cancelled = false;
}
function command(
  program,
  args,
  { cwd, log, allowFailure = false, cleanup = false, timeoutMs = 1200000 } = {},
) {
  if (cancelled && !cleanup)
    return Promise.reject(new Error('CROSS_CANCELLED'));
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, {
      cwd,
      windowsHide: true,
      shell: false,
    });
    active = child;
    const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
    const stream = log
      ? fs.createWriteStream(log, { flags: 'a', mode: 0o600 })
      : null;
    const captured = { stdout: '', stderr: '' };
    const capture = (name) => (chunk) => {
      stream?.write(chunk);
      if (captured[name].length < 8 * 1024 * 1024) captured[name] += chunk;
    };
    child.stdout.on('data', capture('stdout'));
    child.stderr.on('data', capture('stderr'));
    child.once('error', (error) => {
      clearTimeout(timer);
      stream?.end();
      if (active === child) active = null;
      reject(error);
    });
    child.once('close', (code) => {
      stream?.end();
      if (active === child) active = null;
      clearTimeout(timer);
      if (code !== 0 && !allowFailure)
        reject(
          Object.assign(
            new Error(
              cancelled && !cleanup
                ? 'CROSS_CANCELLED'
                : 'CROSS_COMMAND_FAILED',
            ),
            { program, exitCode: code, stderr: captured.stderr },
          ),
        );
      else
        resolve({
          code,
          output: captured.stdout,
          stderr: captured.stderr,
        });
    });
  });
}
module.exports = { command, cancel, resetCancellation };
