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
  const executionSource =
    require('./execution-preflight.cjs').runExecutionPreflight();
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
    const result = spawnSync(
      process.execPath,
      [
        cli,
        'test',
        '--config=playwright.config.cjs',
        ...(listOnly ? ['--list'] : []),
      ],
      {
        timeout: require('./suites.cjs').suite(process.env.CROSS_SUITE)
          .timeoutMs,
        maxBuffer: 2 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, ...(listOnly ? { CROSS_LIST_ONLY: '1' } : {}) },
      },
    );
    fs.writeFileSync(
      `/private/${listOnly ? 'discovery' : 'execution'}-stderr.log`,
      result.stderr || '',
    );
    fs.writeFileSync(
      `/private/${listOnly ? 'discovery' : 'execution'}-stdout.log`,
      result.stdout || '',
    );
    return result.status;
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
  manifest.executionSource = executionSource;
  manifest.playwright = require('@playwright/test/package.json').version;
  manifest.completedAt = new Date().toISOString();
  manifest.suite = process.env.CROSS_SUITE || 'infrastructure';
  if (manifest.suite !== 'infrastructure') {
    manifest.coverage = require('./coverage.cjs').coverage(
      discovered,
      manifest.suite,
    );
    manifest.passed = manifest.passed && manifest.coverage.passed;
    manifest.databaseCorroborationRequired = true;
  }
  fs.writeFileSync(
    '/evidence/acceptance.json',
    JSON.stringify(manifest, null, 2),
  );
  // Raw reports remain on the separate private mount and are never exported.
  console.log(
    manifest.passed
      ? 'CROSS_BROWSER_ACCEPTANCE_PASS'
      : 'CROSS_BROWSER_ACCEPTANCE_FAILED',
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
  } catch (error) {
    save({ mode: 'execution', passed: false, stage: 'runner-failed' });
    console.error(error instanceof Error ? error.message : String(error));
    console.error('PHASE1_RUNNER_FAILED');
    process.exitCode = 1;
  }
