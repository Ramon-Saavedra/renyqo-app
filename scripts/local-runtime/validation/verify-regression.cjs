const assert = require('node:assert/strict');
const { assertPartition, summarizeResults } = require('../../e2e-shards.cjs');
module.exports = (c) => {
  const root = c.path.join(c.directory, 'regression');
  const manifest = JSON.parse(
    c.fs.readFileSync(c.path.join(root, 'e2e-discovery.json')),
  );
  assertPartition(manifest.all, manifest.shards);
  const results = [1, 2].map((shard) =>
    JSON.parse(
      c.fs.readFileSync(c.path.join(root, `e2e-results-${shard}.json`)),
    ),
  );
  for (const [index, result] of results.entries())
    summarizeResults(manifest.shards[index], result, String(index + 1));
  assert.equal(
    new Set(results.flatMap((r) => r.testResults.map((s) => s.name))).size,
    manifest.all.length,
  );
  c.save('regression-final', {
    allDiscoveredSuitesPassed: true,
    suites: manifest.all.length,
    tests: results.reduce((n, r) => n + r.numTotalTests, 0),
    failed: 0,
    skipped: 0,
    sourceResults: [
      'regression/e2e-results-1.json',
      'regression/e2e-results-2.json',
    ],
    shards: results.map((r, index) => ({
      shard: index + 1,
      suites: r.numTotalTestSuites,
      tests: r.numTotalTests,
      startTime: r.startTime,
      lastTestEnd: Math.max(...r.testResults.map((s) => s.endTime)),
      failed: r.numFailedTests,
      pending: r.numPendingTests,
    })),
  });
  console.log(
    'Both complete CI shards verified: no missing, duplicated, failed or skipped suite/test.',
  );
};
