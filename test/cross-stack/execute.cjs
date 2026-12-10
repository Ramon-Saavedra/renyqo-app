const fs = require('node:fs');
const { spawnSync, execFileSync } = require('node:child_process');
function save(manifest) {
  fs.writeFileSync(
    '/evidence/acceptance.json',
    JSON.stringify(manifest, null, 2),
  );
}
function main() {
  save({ mode: 'execution', passed: false, stage: 'runner-initializing' });
  fs.mkdirSync('/private', { recursive: true });
  // Node trusts NODE_EXTRA_CA_CERTS; Chromium trusts this run's CA through NSS.
  fs.mkdirSync('/root/.pki/nssdb', { recursive: true });
  if (!fs.existsSync('/root/.pki/nssdb/cert9.db'))
    execFileSync(
      'certutil',
      ['-N', '-d', 'sql:/root/.pki/nssdb', '--empty-password'],
      { stdio: 'ignore', timeout: 5000 },
    );
  execFileSync(
    'certutil',
    [
      '-A',
      '-d',
      'sql:/root/.pki/nssdb',
      '-n',
      'cross-stack-run',
      '-t',
      'C,,',
      '-i',
      '/certs/ca.crt',
    ],
    { stdio: 'ignore', timeout: 5000 },
  );
  const cli = require.resolve('@playwright/test/cli');
  function run(listOnly) {
    return spawnSync(
      process.execPath,
      [
        cli,
        'test',
        '--config=playwright.config.cjs',
        ...(listOnly ? ['--list'] : []),
      ],
      {
        timeout: 240000,
        maxBuffer: 2 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, ...(listOnly ? { CROSS_LIST_ONLY: '1' } : {}) },
      },
    ).status;
  }
  const discoveryExit = run(true);
  if (fs.existsSync('/private/execution.json'))
    fs.renameSync(
      '/private/execution.json',
      `/private/execution-${Date.now()}.json`,
    );
  const executionExit = discoveryExit === 0 ? run(false) : null;
  const report = fs.existsSync('/private/execution.json')
    ? JSON.parse(fs.readFileSync('/private/execution.json'))
    : null;
  const discovered = fs.existsSync('/private/discovery.json')
    ? JSON.parse(fs.readFileSync('/private/discovery.json'))
    : null;
  const manifest = require('./manifest.cjs').assess(
    discovered,
    report,
    discoveryExit,
    executionExit,
  );
  manifest.runnerNode = process.version;
  manifest.playwright = require('@playwright/test/package.json').version;
  manifest.completedAt = new Date().toISOString();
  fs.writeFileSync(
    '/evidence/acceptance.json',
    JSON.stringify(manifest, null, 2),
  );
  // Raw reports remain on the separate private mount and are never exported.
  console.log(
    manifest.passed
      ? 'PHASE1_BROWSER_ACCEPTANCE_PASS'
      : 'PHASE1_BROWSER_ACCEPTANCE_FAILED',
  );
  process.exitCode = manifest.passed ? 0 : 1;
}
if (fs.existsSync('/private/shutdown-probe-request.json')) {
  require('./shutdown-live.cjs')
    .run()
    .catch(() => {
      console.error('GATEWAY_LIVE_PROBE_FAILED');
      process.exitCode = 1;
    });
} else
  try {
    main();
  } catch {
    save({ mode: 'execution', passed: false, stage: 'runner-failed' });
    console.error('PHASE1_RUNNER_FAILED');
    process.exitCode = 1;
  }
