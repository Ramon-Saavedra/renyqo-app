const required = [
  'phase1: trusted browser authentication, CSRF and actual WebSocket',
  'phase2: rental lifecycle, privacy, viewings and online/offline delivery',
  'phase2: authorization and tenant isolation',
  'phase2: concurrent completion same-candidate',
  'phase2: concurrent completion different-candidates',
];
function titles(report) {
  return [
    ...(report?.specs || []).map((s) => s.title),
    ...(report?.suites || []).flatMap(titles),
  ];
}
function coverage(report) {
  const found = titles(report);
  return {
    required,
    found,
    passed:
      found.length === required.length &&
      required.every((title) => found.filter((t) => t === title).length === 1),
  };
}
module.exports = { coverage, required };
