const { rentalTitles: required, suite } = require('./suites.cjs');
function titles(report) {
  return [
    ...(report?.specs || []).map((s) => s.title),
    ...(report?.suites || []).flatMap(titles),
  ];
}
function coverage(report, name = 'rental') {
  const required = suite(name).required;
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
