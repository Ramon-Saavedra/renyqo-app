// Both initial builds and revisions must run the same infrastructure gates.
const names = Object.freeze([
  'resources',
  'manifest',
  'shutdown',
  'gateway',
  'suite-registry',
  'rental-shutdown',
  'coverage',
  'rental-event-evidence',
  'phase3a-observer',
  'phase3b-observer',
  'realtime-admission',
  'client-networks',
  'client-proxy',
  'execution-source',
  'execution-preflight',
  'overlay-preflight',
  'runner-node',
  'source-overlay',
  'revise',
]);
function guardFiles() {
  return names.map(
    (name) => `/verification/scripts/cross-stack/${name}.test.cjs`,
  );
}
function guardContainerArgs() {
  return ['--env', 'NODE_PATH=/app/node_modules'];
}
module.exports = { guardFiles, guardContainerArgs };
