// Explicit development iteration. Preserve every old input and evidence file.
const fs = require('node:fs');
const path = require('node:path');
const { treeHash, root } = require('./prepare.cjs');
const { serializeEnv } = require('../local-runtime/env-file.cjs');
const { createHash } = require('node:crypto');
function revise(state, resources) {
  if (
    state.suite === 'infrastructure' ||
    resources.containers.some((c) => c.running)
  )
    throw new Error('REVISION_REQUIRES_STOPPED_RENTAL_RUN');
  const revision = String(Date.now());
  const directory = path.join(state.directory, 'revisions', revision);
  fs.mkdirSync(directory, { recursive: true });
  for (const [source, target] of [
    ['scripts/cross-stack/container', 'checks'],
    ['test/cross-stack', 'suite'],
  ])
    fs.cpSync(path.join(root, source), path.join(directory, target), {
      recursive: true,
    });
  fs.copyFileSync(
    path.join(root, 'test/cross-stack/suites.cjs'),
    path.join(directory, 'checks/suites.cjs'),
  );
  fs.copyFileSync(
    path.join(root, 'infra/cross-stack/Dockerfile.runner'),
    path.join(directory, 'suite/Dockerfile'),
  );
  const jobs = Object.fromEntries(
    ['fixture', 'runner', 'observer'].map((name) => [
      name,
      `${name}-r${revision}`,
    ]),
  );
  let overlay = fs.readFileSync(
    path.join(root, 'infra/cross-stack/compose.yml'),
    'utf8',
  );
  for (const [name, versioned] of Object.entries(jobs))
    overlay = overlay.replace(`  ${name}:`, `  ${versioned}:`);
  fs.writeFileSync(path.join(directory, 'compose.yml'), overlay);
  for (const source of ['scripts/cross-stack', 'test/cross-stack'])
    fs.cpSync(
      path.join(root, source),
      path.join(directory, 'verification', source),
      { recursive: true },
    );
  fs.mkdirSync(path.join(directory, 'verification/infra/cross-stack'), {
    recursive: true,
  });
  fs.copyFileSync(
    path.join(root, 'infra/cross-stack/gateway.cjs'),
    path.join(directory, 'verification/infra/cross-stack/gateway.cjs'),
  );
  const envFile = path.join(state.directory, 'private/compose.env');
  fs.copyFileSync(envFile, path.join(directory, 'previous-compose.env'));
  const env = require('dotenv').parse(fs.readFileSync(envFile));
  env.CROSS_CHECKS = path.join(directory, 'checks').replaceAll('\\', '/');
  for (const name of ['fixture', 'browser'])
    fs.mkdirSync(path.join(directory, name));
  env.CROSS_FIXTURE = path.join(directory, 'fixture').replaceAll('\\', '/');
  env.CROSS_BROWSER = path.join(directory, 'browser').replaceAll('\\', '/');
  env.CROSS_RUNNER_IMAGE = `${state.project}:runner-${revision}`;
  fs.writeFileSync(envFile, serializeEnv(env), { mode: 0o600 });
  state.revisions ||= [];
  const entry = {
    revision,
    directory,
    suiteHash: treeHash(path.join(directory, 'suite')),
    checksHash: treeHash(path.join(directory, 'checks')),
    composeHash: createHash('sha256').update(overlay).digest('hex'),
    verificationHash: treeHash(path.join(directory, 'verification')),
    runnerImage: env.CROSS_RUNNER_IMAGE,
    at: new Date().toISOString(),
  };
  state.revisions.push(entry);
  state.activeOverlay = path.join(directory, 'compose.yml');
  state.jobs = jobs;
  state.browserDirectory = path.join(directory, 'browser');
  return entry;
}
module.exports = { revise };
