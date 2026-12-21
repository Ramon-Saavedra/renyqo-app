const fs = require('node:fs');
const { suite } = require('../../test/cross-stack/suites.cjs');
const {
  clientServiceName,
} = require('../../test/cross-stack/support/client-network.cjs');
function serviceNames(name) {
  const definition = suite(name);
  const cohorts = [
    ...(definition.required.some((title) => title.startsWith('phase1:'))
      ? ['infrastructure', 'isolation-control']
      : []),
    ...definition.scenarios,
  ];
  return [...new Set(cohorts)].map(clientServiceName);
}
function injectIntoCompose(composePath, suiteName) {
  const fragment = serviceNames(suiteName)
    .map(
      (service) => `
  ${service}:
    image: \${LOCAL_IMAGE}
    init: true
    command: ['node', '/client-proxy.cjs']
    volumes: ['\${LOCAL_DIRECTORY}/client-proxy.cjs:/client-proxy.cjs:ro']
    networks: [runtime]
    labels: *labels
`,
    )
    .join('');
  const content = fs.readFileSync(composePath, 'utf8');
  const index = content.indexOf('\nnetworks:');
  if (index < 0) throw new Error('COMPOSE_NETWORKS_MARKER_MISSING');
  fs.writeFileSync(
    composePath,
    content.slice(0, index) + fragment + content.slice(index),
  );
}
module.exports = { serviceNames, injectIntoCompose };
