const { setTimeout: delay } = require('node:timers/promises');
const { execFileSync } = require('node:child_process');
const c = require('./context.cjs');
async function run() {
  const checkpoint = c.path.join(c.directory, 'regression-final.json');
  const deadline = Date.now() + 60 * 60 * 1000;
  while (!c.fs.existsSync(checkpoint)) {
    if (Date.now() > deadline)
      throw new Error('Full regression did not complete within one hour');
    await delay(1000);
  }
  if (!JSON.parse(c.fs.readFileSync(checkpoint)).allDiscoveredSuitesPassed)
    throw new Error(
      'Full regression failed; investigate before lifecycle fixtures',
    );
  for (const script of ['prepare', 'processing', 'backup-restore']) {
    console.log(`Starting reliability stage: ${script}`);
    execFileSync(
      process.execPath,
      [`scripts/local-runtime/validation/${script}.cjs`, c.profile],
      { cwd: c.root, stdio: 'inherit' },
    );
  }
  console.log(
    'Final reliability lifecycle and isolated restoration finished. Resources remain stopped pending approved cleanup.',
  );
}
void run().catch((error) => {
  console.error(
    JSON.stringify({
      signal: 'RELIABILITY_VALIDATION_FAILED',
      code: error.code || error.name,
    }),
  );
  process.exitCode = 1;
});
