// Portable cancellation control exercises the same handler as SIGINT/SIGTERM.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { root } = require('./prepare.cjs');
const id = process.argv[2];
if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(id || ''))
  throw new Error('Run ID required');
const directory = path.join(root, '.tmp/cross-stack', id);
function run(args, cancellation) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        path.join(__dirname, 'run.cjs'),
        ...args,
        '--id',
        id,
        '--control-stdin',
        'true',
      ],
      { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
    );
    let output = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('LIFECYCLE_PROBE_TIMEOUT'));
    }, 180000);
    child.stdout.on('data', (chunk) => {
      output += chunk;
      if (cancellation && output.includes('CROSS_CANCEL_PROBE_READY')) {
        cancellation = false;
        child.stdin.write('cancel\n');
      }
    });
    child.stderr.resume();
    child.once('error', reject);
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}
async function main() {
  const failureExit = await run(['resume', '--fail-after-services', 'true']);
  const failed = JSON.parse(
    fs.readFileSync(path.join(directory, 'manifest.json')),
  );
  assert.notEqual(failureExit, 0);
  assert.equal(failed.failure.code, 'INJECTED_STARTUP_FAILURE');
  assert.equal(failed.shutdownVerified, true);
  const cancellationExit = await run(['cancel-probe'], true);
  const cancelled = JSON.parse(
    fs.readFileSync(path.join(directory, 'manifest.json')),
  );
  assert.equal(cancellationExit, 0);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.shutdownVerified, true);
  fs.writeFileSync(
    path.join(directory, 'evidence/lifecycle-probes.json'),
    JSON.stringify(
      {
        failureExit,
        failureShutdown: failed.shutdownVerified,
        cancellationExit,
        cancellationShutdown: cancelled.shutdownVerified,
        control: 'portable stdin; shared signal handler',
      },
      null,
      2,
    ),
  );
  console.log('FAILED_STARTUP_AND_CANCELLATION_PASS');
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
