const { command } = require('./process.cjs');
const path = require('node:path');
async function json(args) {
  const result = await command('docker', args, { cleanup: true });
  return JSON.parse(result.output || '[]');
}
async function inventory(project) {
  const filter = project ? ['--filter', `label=io.renyqo.run=${project}`] : [];
  const containers = (
    await command('docker', ['ps', '-aq', ...filter], { cleanup: true })
  ).output
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const volumes = (
    await command('docker', ['volume', 'ls', '-q', ...filter], {
      cleanup: true,
    })
  ).output
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const networks = (
    await command('docker', ['network', 'ls', '-q', ...filter], {
      cleanup: true,
    })
  ).output
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const imageIds = [
    ...new Set(
      (
        await command('docker', ['image', 'ls', '-q', ...filter], {
          cleanup: true,
        })
      ).output
        .trim()
        .split(/\s+/)
        .filter(Boolean),
    ),
  ];
  return {
    images: imageIds.length
      ? (await json(['image', 'inspect', ...imageIds])).map((i) => ({
          id: i.Id,
          tags: i.RepoTags,
          digests: i.RepoDigests,
          size: i.Size,
          labels: i.Config.Labels,
        }))
      : [],
    containers: containers.length
      ? (await json(['inspect', ...containers])).map((c) => ({
          id: c.Id,
          name: c.Name,
          labels: c.Config.Labels,
          image: c.Image,
          mounts: c.Mounts,
          networks: c.NetworkSettings.Networks,
          ports: c.HostConfig.PortBindings,
          running: c.State.Running,
          exitCode: c.State.ExitCode,
          startedAt: c.State.StartedAt,
          finishedAt: c.State.FinishedAt,
          oomKilled: c.State.OOMKilled,
          health: c.State.Health?.Status,
        }))
      : [],
    volumes: volumes.length
      ? await json(['volume', 'inspect', ...volumes])
      : [],
    networks: networks.length
      ? (await json(['network', 'inspect', ...networks])).map((n) => ({
          id: n.Id,
          name: n.Name,
          labels: n.Labels,
          internal: n.Internal,
          containers: n.Containers,
        }))
      : [],
  };
}
function bindPath(input) {
  return input
    .replace(/^\/run\/desktop\/mnt\/host\/([a-z])\//, '$1:/')
    .replace(/^\/host_mnt\/([a-z])\//, '$1:/')
    .replaceAll('\\', '/')
    .toLowerCase();
}
function assertOwned(data, project, directory) {
  if (!/^renyqo-cross-[a-z0-9-]+$/.test(project))
    throw new Error('RESOURCE_PROJECT_REFUSED');
  const base = bindPath(path.resolve(directory)) + '/';
  for (const resource of [
    ...data.containers,
    ...data.volumes,
    ...data.networks,
  ]) {
    const labels = resource.labels || resource.Labels;
    if (
      labels?.['io.renyqo.run'] !== project ||
      labels['io.renyqo.project'] !== 'renyqo-app' ||
      labels['io.renyqo.purpose'] !== 'cross-stack' ||
      labels['io.renyqo.disposable'] !== 'true'
    )
      throw new Error('RESOURCE_OWNERSHIP_REFUSED');
  }
  const names = new Set(data.volumes.map((v) => v.Name));
  const networkIds = new Set(data.networks.map((n) => n.id));
  for (const container of data.containers) {
    if (
      container.ports &&
      Object.values(container.ports).some((v) => v?.length)
    )
      throw new Error('PUBLISHED_PORT_REFUSED');
    for (const mount of container.mounts) {
      if (mount.Type === 'bind' && !bindPath(mount.Source).startsWith(base))
        throw new Error('FOREIGN_BIND_REFUSED');
      if (mount.Type === 'volume' && !names.has(mount.Name))
        throw new Error('FOREIGN_VOLUME_REFUSED');
      if (/docker.sock|docker_engine/i.test(mount.Destination))
        throw new Error('DOCKER_SOCKET_REFUSED');
    }
    for (const [name, network] of Object.entries(container.networks || {})) {
      if (name === 'none') continue;
      if (!networkIds.has(network.NetworkID))
        throw new Error('FOREIGN_NETWORK_REFUSED');
    }
  }
  const ids = new Set(data.containers.map((c) => c.id));
  for (const network of data.networks) {
    if (!network.internal) throw new Error('EXTERNAL_NETWORK_REFUSED');
    if (Object.keys(network.containers || {}).some((id) => !ids.has(id)))
      throw new Error('FOREIGN_NETWORK_CONSUMER');
  }
}
async function verifyNoForeignConsumers(data) {
  const all = await inventory();
  const ownIds = new Set(data.containers.map((c) => c.id));
  const names = new Set(data.volumes.map((v) => v.Name));
  if (
    all.containers.some(
      (c) => !ownIds.has(c.id) && c.mounts.some((m) => names.has(m.Name)),
    )
  )
    throw new Error('FOREIGN_VOLUME_CONSUMER');
}
module.exports = { inventory, assertOwned, verifyNoForeignConsumers };
