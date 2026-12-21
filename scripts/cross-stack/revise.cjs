// Explicit development iteration. Preserve every old input and evidence file.
const fs = require('node:fs');
const path = require('node:path');
const { treeHash, root } = require('./prepare.cjs');
const { serializeEnv } = require('../local-runtime/env-file.cjs');
const { createHash } = require('node:crypto');
const {
  snapshotExecutionInputs,
  writeComposeOverlay,
} = require('./execution-inputs.cjs');
function revise(state, resources) {
  if (
    state.suite === 'infrastructure' ||
    resources.containers.some((c) => c.running)
  )
    throw new Error('REVISION_REQUIRES_STOPPED_RENTAL_RUN');
  const revision = String(
    Math.max(Date.now(), Number(state.revisions?.at(-1)?.revision || 0) + 1),
  );
  const directory = path.join(state.directory, 'revisions', revision);
  fs.mkdirSync(directory, { recursive: true });
  const { executionSource, executionSourceFile } = snapshotExecutionInputs(
    root,
    directory,
    state.suite,
  );
  const jobs = Object.fromEntries(
    ['fixture', 'runner', 'observer'].map((name) => [
      name,
      `${name}-r${revision}`,
    ]),
  );
  const composeFile = path.join(directory, 'compose.yml');
  writeComposeOverlay(
    root,
    composeFile,
    state.suite,
    state.networkSubnet,
    jobs,
  );
  const envFile = path.join(state.directory, 'private/compose.env');
  fs.copyFileSync(envFile, path.join(directory, 'previous-compose.env'));
  const env = require('dotenv').parse(fs.readFileSync(envFile));
  env.CROSS_EXECUTION_SOURCE = executionSourceFile.replaceAll('\\', '/');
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
    composeHash: createHash('sha256')
      .update(fs.readFileSync(composeFile))
      .digest('hex'),
    executionSource,
    executionSourceFile,
    verificationHash: treeHash(path.join(directory, 'verification')),
    runnerImage: env.CROSS_RUNNER_IMAGE,
    at: new Date().toISOString(),
  };
  state.revisions.push(entry);
  state.activeOverlay = path.join(directory, 'compose.yml');
  state.jobs = jobs;
  state.activeExecutionSource = executionSourceFile;
  state.browserDirectory = path.join(directory, 'browser');
  return entry;
}
module.exports = { revise };
