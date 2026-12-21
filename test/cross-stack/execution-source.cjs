const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

function suiteFiles(directory, relative = '') {
  return fs
    .readdirSync(path.join(directory, relative), { withFileTypes: true })
    .filter((entry) => entry.name !== 'node_modules')
    .flatMap((entry) => {
      const file = path.posix.join(relative, entry.name);
      if (entry.isSymbolicLink()) throw new Error('EXECUTION_SOURCE_SYMLINK');
      return entry.isDirectory() ? suiteFiles(directory, file) : [file];
    })
    .sort();
}

function fileHash(filePath) {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function captureSuiteExecutionSource(
  suiteDirectory,
  suiteName = 'infrastructure',
) {
  const files = {};
  for (const relative of suiteFiles(suiteDirectory)) {
    const absolute = path.join(suiteDirectory, relative);
    if (!fs.existsSync(absolute))
      throw new Error(`EXECUTION_SOURCE_MISSING:${relative}`);
    files[relative] = fileHash(absolute);
  }
  const suiteDef = require(path.join(suiteDirectory, 'suites.cjs')).suite(
    suiteName,
  );
  return {
    capturedAt: new Date().toISOString(),
    suite: suiteName,
    playwrightTimeoutMs: suiteDef.playwrightTimeoutMs || 60000,
    suiteTimeoutMs: suiteDef.timeoutMs,
    grep: suiteDef.grep || null,
    files,
  };
}

function verifySuiteExecutionSource(suiteDirectory, expected, suiteName) {
  if (!expected || typeof expected !== 'object')
    throw new Error('EXECUTION_SOURCE_EXPECTED_MISSING');
  const actual = captureSuiteExecutionSource(suiteDirectory, suiteName);
  if (
    actual.suite !== expected.suite ||
    actual.playwrightTimeoutMs !== expected.playwrightTimeoutMs ||
    actual.suiteTimeoutMs !== expected.suiteTimeoutMs ||
    actual.grep !== expected.grep
  )
    throw new Error('EXECUTION_SOURCE_CONFIG_MISMATCH');
  if (
    JSON.stringify(Object.keys(actual.files)) !==
    JSON.stringify(Object.keys(expected.files || {}))
  )
    throw new Error('EXECUTION_SOURCE_FILESET_MISMATCH');
  for (const relative of Object.keys(actual.files)) {
    if (actual.files[relative] !== expected.files[relative]) {
      throw new Error(`EXECUTION_SOURCE_MISMATCH:${relative}`);
    }
  }
  return actual;
}

module.exports = {
  suiteFiles,
  captureSuiteExecutionSource,
  verifySuiteExecutionSource,
};
