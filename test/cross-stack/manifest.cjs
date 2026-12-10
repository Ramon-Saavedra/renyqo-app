function specs(report) {
  return (report?.suites || []).flatMap((s) => [
    ...(s.specs || []),
    ...specs(s),
  ]);
}
function assess(discovered, report, discoveryExit, executionExit) {
  const expected = specs(discovered)
    .map((s) => s.id)
    .sort();
  const executed = report
    ? specs(report)
        .filter(
          (s) =>
            s.tests.length > 0 &&
            s.tests.every(
              (t) =>
                t.results.length === 1 &&
                t.status === 'expected' &&
                t.results.every((r) => r.status === 'passed'),
            ),
        )
        .map((s) => s.id)
        .sort()
    : [];
  const passed =
    discoveryExit === 0 &&
    executionExit === 0 &&
    expected.length > 0 &&
    new Set(expected).size === expected.length &&
    JSON.stringify(expected) === JSON.stringify(executed) &&
    !report.stats.skipped &&
    !report.stats.flaky &&
    !report.stats.unexpected &&
    !report.errors?.length;
  return {
    mode: 'execution',
    discoveryExit,
    executionExit,
    expected,
    executed,
    passed: Boolean(passed),
  };
}
module.exports = { assess };
