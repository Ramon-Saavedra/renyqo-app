const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { root } = require('./prepare.cjs');
const {
  inventory,
  assertOwned,
  verifyNoForeignConsumers,
} = require('./resources.cjs');
const { command } = require('./process.cjs');
function identity(data) {
  return {
    containers: data.containers.map((c) => c.id).sort(),
    volumes: data.volumes
      .map((v) => ({ name: v.Name, createdAt: v.CreatedAt, driver: v.Driver }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    networks: data.networks.map((n) => n.id).sort(),
  };
}
async function main() {
  const [action, id, approvedHash] = process.argv.slice(2);
  if (
    !['plan', 'execute'].includes(action) ||
    !/^[a-z0-9][a-z0-9-]{0,40}$/.test(id || '')
  )
    throw new Error(
      'Usage: cleanup.cjs plan <run-id>; execute <run-id> <explicitly-approved-plan-sha256>',
    );
  const directory = path.join(root, '.tmp/cross-stack', id);
  const project = `renyqo-cross-${id}`;
  const current = await inventory(project);
  assertOwned(current, project, directory);
  await verifyNoForeignConsumers(current);
  if (current.containers.some((c) => c.running))
    throw new Error('STOP_BEFORE_CLEANUP');
  const file = path.join(directory, 'evidence/cleanup-plan.json');
  if (action === 'plan') {
    fs.writeFileSync(
      file,
      JSON.stringify(
        {
          project,
          directory,
          resources: identity(current),
          inspection: current,
          imagesAndBuildCache: 'preserved',
          generatedFiles: 'preserved',
        },
        null,
        2,
      ),
    );
    console.log(
      JSON.stringify(
        {
          plan: file,
          sha256: createHash('sha256')
            .update(fs.readFileSync(file))
            .digest('hex'),
          resources: identity(current),
        },
        null,
        2,
      ),
    );
    return;
  }
  const bytes = fs.readFileSync(file);
  if (
    !/^[a-f0-9]{64}$/.test(approvedHash || '') ||
    createHash('sha256').update(bytes).digest('hex') !== approvedHash
  )
    throw new Error('EXACT_PLAN_APPROVAL_REQUIRED');
  const plan = JSON.parse(bytes);
  if (
    plan.project !== project ||
    plan.directory !== directory ||
    JSON.stringify(plan.resources) !== JSON.stringify(identity(current))
  )
    throw new Error('RESOURCE_IDENTITIES_CHANGED');
  // Operator must obtain user approval for this exact plan before invoking execute.
  for (const id of plan.resources.containers)
    await command('docker', ['container', 'rm', id]);
  // Recheck remaining consumers after removal, before touching data.
  const remaining = await inventory(project);
  assertOwned(remaining, project, directory);
  await verifyNoForeignConsumers(remaining);
  for (const id of plan.resources.networks)
    await command('docker', ['network', 'rm', id]);
  for (const volume of plan.resources.volumes)
    await command('docker', ['volume', 'rm', volume.name]);
  fs.writeFileSync(
    path.join(directory, 'evidence/cleanup-result.json'),
    JSON.stringify(
      {
        approvedHash,
        removed: plan.resources,
        completedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
