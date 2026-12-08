const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const results = [];
function run(args, env = process.env) {
  const started = Date.now();
  const result = spawnSync(process.execPath, args, { env, stdio: 'inherit' });
  results.push({
    command: ['node', ...args],
    exitCode: result.status,
    signal: result.signal,
    elapsedMs: Date.now() - started,
  });
  fs.writeFileSync('/results/commands.json', JSON.stringify(results, null, 2));
}
if (process.argv.includes('--run')) {
  const requested = process.argv.find((arg) => /^--shard=[12]$/.test(arg));
  for (const shard of requested ? [Number(requested.slice(-1))] : [1, 2]) {
    run([
      '--test',
      ...fs
        .readdirSync('scripts/local-runtime')
        .filter((f) => f.endsWith('.test.cjs'))
        .map((f) => 'scripts/local-runtime/' + f),
    ]);
    run(
      [
        '--test',
        'scripts/e2e-shards.test.cjs',
        'scripts/provision-failure.test.cjs',
        'scripts/backend-source-provenance.test.cjs',
      ],
      {
        ...process.env,
        PROVISION_DIAGNOSTIC_URL: process.env.E2E_DATABASE_URL,
      },
    );
    run(['scripts/e2e-shards.cjs', 'discover', '/results/e2e-discovery.json']);
    run([
      '--experimental-vm-modules',
      '--require',
      './test/pg-client-query-overlap-warnings.cjs',
      './node_modules/jest/bin/jest.js',
      '--config',
      './test/jest-e2e.json',
      `--shard=${shard}/2`,
      '--passWithNoTests=false',
      '--json',
      `--outputFile=/results/e2e-results-${shard}.json`,
    ]);
    run([
      'scripts/e2e-shards.cjs',
      'report',
      '/results/e2e-discovery.json',
      String(shard),
      `/results/e2e-results-${shard}.json`,
    ]);
  }
  process.exitCode = results.some((r) => r.exitCode !== 0) ? 1 : 0;
} else {
  setInterval(() => {}, 60000);
}
