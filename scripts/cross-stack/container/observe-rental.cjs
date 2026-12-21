const fs = require('node:fs'),
  assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { Pool } = createRequire('/app/package.json')('pg');
const { openReadOnly } = require('./observation/access.cjs');
const { observeRental } = require('./observation/rental.cjs');
const { observePhase3a } = require('./observation/phase3a.cjs');
const { observePhase3b } = require('./observation/phase3b.cjs');
async function main() {
  const url = new URL(process.env.OBSERVER_DATABASE_URL);
  assert.equal(url.hostname, 'db');
  assert.equal(url.pathname, '/renyqo_e2e');
  assert.equal(url.username, 'cross_stack_observer');
  const request = JSON.parse(fs.readFileSync('/private/observer-request.json'));
  const { nonce, requestId } = request;
  assert.ok(['preflight', 'offline', 'final', 'evidence'].includes(nonce));
  assert.match(requestId, /^[a-f0-9-]{36}$/);
  const pool = new Pool({
    connectionString: url.toString(),
    connectionTimeoutMillis: 5000,
    max: 1,
  });
  const report = {
    passed: false,
    run: process.env.CROSS_RUN,
    nonce,
    requestId,
    observations: [],
    errors: [],
  };
  let client;
  try {
    client = await pool.connect();
    Object.assign(report, await openReadOnly(client, report.run));
    if (nonce !== 'preflight') {
      for (const [file, observe] of [
        ['rental-proof.json', observeRental],
        ['phase3a-proof.json', observePhase3a],
        ['phase3b-proof.json', observePhase3b],
      ]) {
        if (nonce === 'offline' && file !== 'rental-proof.json') continue;
        const full = '/private/' + file;
        if (!fs.existsSync(full)) {
          if (
            nonce === 'final' &&
            ((file === 'rental-proof.json' &&
              require('./suites.cjs')
                .suite(process.env.CROSS_SUITE)
                .scenarios.includes('lifecycle')) ||
              (file === 'phase3a-proof.json' &&
                (process.env.CROSS_SUITE.startsWith('phase3a') ||
                  process.env.CROSS_SUITE === 'phase3b')) ||
              (file === 'phase3b-proof.json' &&
                process.env.CROSS_SUITE.startsWith('phase3b')))
          )
            report.errors.push(file + ' missing');
          continue;
        }
        const proof = JSON.parse(fs.readFileSync(full));
        assert.equal(proof.run, report.run);
        try {
          await observe(client, proof, nonce, report);
        } catch (e) {
          report.errors.push(e.message);
        }
        if (nonce === 'final' && file === 'phase3a-proof.json')
          try {
            assert.deepEqual(
              proof.scenarios.map((s) => s.name).sort(),
              require('./suites.cjs')
                .suite(process.env.CROSS_SUITE)
                .scenarios.filter((id) =>
                  require('./suites.cjs').phase3aScenarios.includes(id),
                )
                .sort(),
            );
          } catch {
            report.errors.push('Phase3A coverage incomplete');
          }
        if (nonce === 'final' && file === 'phase3b-proof.json')
          try {
            assert.deepEqual(
              proof.scenarios.map((s) => s.name).sort(),
              require('./suites.cjs').phase3bScenarios.slice().sort(),
            );
          } catch {
            report.errors.push('Phase3B coverage incomplete');
          }
      }
    }
    await client.query('COMMIT');
    report.passed = report.errors.length === 0;
    report.completedAt = new Date().toISOString();
  } catch (e) {
    report.errors.push(e.message);
  } finally {
    if (client) {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
    }
    await pool.end();
    fs.writeFileSync(
      '/evidence/observer-' + nonce + '.json',
      JSON.stringify(report, null, 2),
    );
  }
  if (!report.passed) {
    console.error(
      JSON.stringify({ signal: 'OBSERVER_FAILED', errors: report.errors }),
    );
    process.exitCode = 1;
  }
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
