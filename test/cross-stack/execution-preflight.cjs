const fs = require('node:fs');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');

function assertNodeRuntime(version = process.version) {
  if (version !== 'v22.24.0')
    throw new Error(`RUNNER_NODE_MISMATCH:${version}`);
}

function assertPlaywrightConfig(suiteName) {
  const suite = require('./suites.cjs').suite(suiteName);
  const config = require('./playwright.config.cjs');
  const expected = suite.playwrightTimeoutMs ?? 60000;
  if (config.timeout !== expected) {
    throw new Error(
      `PLAYWRIGHT_TIMEOUT_MISMATCH:${config.timeout}:${expected}`,
    );
  }
  assert.equal(config.workers, 1);
  assert.equal(config.retries, 0);
  assert.equal(config.forbidOnly, true);
  assert.equal(config.failOnFlakyTests, true);
  assert.equal(config.expect.timeout, 15000);
  assert.deepEqual(config.testMatch, suite.match);
  assert.equal(config.grep?.source || null, suite.grep || null);
}

function assertExecutionSource(
  suiteName,
  directory = __dirname,
  sourceFile = '/execution-source.json',
) {
  const bytes = fs.readFileSync(sourceFile);
  const expected = JSON.parse(bytes.toString('utf8'));
  const actual = require('./execution-source.cjs').verifySuiteExecutionSource(
    directory,
    expected,
    suiteName,
  );
  return {
    ...actual,
    manifestSha256: createHash('sha256').update(bytes).digest('hex'),
  };
}

function assertBrowserRuntime() {
  const version = require('@playwright/test/package.json').version;
  if (version !== '1.65.2') {
    throw new Error(`PLAYWRIGHT_VERSION_MISMATCH:${version}`);
  }
  if (!fs.existsSync(require('@playwright/test').chromium.executablePath()))
    throw new Error('PLAYWRIGHT_BROWSER_MISSING');
}

function runExecutionPreflight() {
  const suiteName = process.env.CROSS_SUITE || 'infrastructure';
  assertNodeRuntime();
  const source = assertExecutionSource(suiteName);
  assertPlaywrightConfig(suiteName);
  assertBrowserRuntime();
  return source;
}

module.exports = {
  runExecutionPreflight,
  assertNodeRuntime,
  assertPlaywrightConfig,
  assertExecutionSource,
};
