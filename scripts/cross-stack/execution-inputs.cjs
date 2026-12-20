const fs = require('node:fs');
const path = require('node:path');
const { networkOverlay } = require('./network-subnet.cjs');
const { injectIntoCompose } = require('./client-networks.cjs');
const { captureSuiteExecutionSource } = require('./execution-source.cjs');

function writeComposeOverlay(root, file, suite, subnet, jobs = {}) {
  let overlay = fs.readFileSync(
    path.join(root, 'infra/cross-stack/compose.yml'),
    'utf8',
  );
  for (const [name, versioned] of Object.entries(jobs))
    overlay = overlay.replace(`  ${name}:`, `  ${versioned}:`);
  fs.writeFileSync(file, overlay + networkOverlay(subnet));
  injectIntoCompose(file, suite);
}

function snapshotExecutionInputs(
  root,
  directory,
  suite,
  checks = path.join(directory, 'checks'),
  sourceFile = path.join(directory, 'execution-source.json'),
) {
  fs.cpSync(path.join(root, 'scripts/cross-stack/container'), checks, {
    recursive: true,
  });
  fs.copyFileSync(
    path.join(root, 'test/cross-stack/suites.cjs'),
    path.join(checks, 'suites.cjs'),
  );
  fs.cpSync(
    path.join(root, 'test/cross-stack'),
    path.join(directory, 'suite'),
    { recursive: true },
  );
  fs.copyFileSync(
    path.join(root, 'infra/cross-stack/Dockerfile.runner'),
    path.join(directory, 'suite/Dockerfile'),
  );
  for (const source of ['scripts/cross-stack', 'test/cross-stack'])
    fs.cpSync(
      path.join(root, source),
      path.join(directory, 'verification', source),
      { recursive: true },
    );
  // revise/prepare reuse these existing serializers/configuration helpers.
  const runtime = path.join(directory, 'verification/scripts/local-runtime');
  fs.mkdirSync(runtime, { recursive: true });
  for (const file of ['env-file.cjs', 'storage-config.cjs'])
    fs.copyFileSync(
      path.join(root, 'scripts/local-runtime', file),
      path.join(runtime, file),
    );
  const infra = path.join(directory, 'verification/infra/cross-stack');
  fs.mkdirSync(infra, { recursive: true });
  for (const file of [
    'gateway.cjs',
    'client-proxy.cjs',
    'Dockerfile.runner',
    'compose.yml',
  ])
    fs.copyFileSync(
      path.join(root, 'infra/cross-stack', file),
      path.join(infra, file),
    );
  const executionSource = captureSuiteExecutionSource(
    path.join(directory, 'suite'),
    suite,
  );
  fs.mkdirSync(path.dirname(sourceFile), { recursive: true });
  fs.writeFileSync(sourceFile, JSON.stringify(executionSource, null, 2));
  return { executionSource, executionSourceFile: sourceFile };
}
module.exports = { writeComposeOverlay, snapshotExecutionInputs };
