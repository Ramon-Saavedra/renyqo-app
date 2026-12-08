const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function inventory(config, directory) {
  const docker = (args) =>
    execFileSync('docker', args, { encoding: 'utf8' }).trim();
  const list = (args) => docker(args).split(/\r?\n/).filter(Boolean);
  const containers = list(['ps', '-aq']).map((id) => {
    const [item] = JSON.parse(docker(['inspect', '--size', id]));
    return {
      id: item.Id,
      name: item.Name.slice(1),
      image: item.Image,
      labels: item.Config.Labels,
      state: item.State.Status,
      writableBytes: item.SizeRw,
      mounts: item.Mounts.map((mount) => ({
        type: mount.Type,
        name: mount.Name,
        source: mount.Source,
        destination: mount.Destination,
        writable: mount.RW,
      })),
    };
  });
  const volumes = list(['volume', 'ls', '-q']).map((name) => {
    const [item] = JSON.parse(docker(['volume', 'inspect', name]));
    return { name, labels: item.Labels };
  });
  const networks = list(['network', 'ls', '-q']).map((id) => {
    const [item] = JSON.parse(docker(['network', 'inspect', id]));
    return {
      id: item.Id,
      name: item.Name,
      labels: item.Labels,
      containers: Object.keys(item.Containers || {}),
    };
  });
  const images = list(['image', 'ls', '-aq', '--no-trunc'])
    .filter((id, i, all) => all.indexOf(id) === i)
    .map((id) => {
      const [item] = JSON.parse(docker(['image', 'inspect', id]));
      return {
        id,
        tags: item.RepoTags,
        bytes: item.Size,
        labels: item.Config.Labels,
      };
    });
  const owned = (item) =>
    item.labels?.['io.renyqo.run'] === config.LOCAL_PROJECT;
  const evidence = {
    capturedAt: new Date().toISOString(),
    project: config.LOCAL_PROJECT,
    containers,
    volumes,
    networks,
    images,
    systemDiskUsage: docker(['system', 'df']),
    buildCache: docker(['buildx', 'du']),
    taskOwned: {
      containers: containers.filter(owned),
      volumes: volumes.filter(owned),
      networks: networks.filter(owned),
      images: images.filter(owned),
    },
  };
  fs.writeFileSync(
    path.join(directory, 'inventory.json'),
    JSON.stringify(evidence, null, 2),
  );
  const manifestPath = path.join(directory, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath));
  manifest.resources = evidence.taskOwned;
  manifest.status = 'retained-for-validation';
  manifest.retentionReason =
    'Await explicit approval before removing task-owned resources';
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  console.log(
    JSON.stringify({
      inventory: path.join(directory, 'inventory.json'),
      ownedContainers: evidence.taskOwned.containers.length,
      ownedVolumes: evidence.taskOwned.volumes.length,
      ownedNetworks: evidence.taskOwned.networks.length,
      ownedImages: evidence.taskOwned.images.length,
    }),
  );
}
module.exports = { inventory };
