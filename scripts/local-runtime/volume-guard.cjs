const { execFileSync } = require('node:child_process');

function assertVolumeAvailable(volume, project, docker = execFileSync) {
  const ids = docker('docker', ['ps', '-q', '--filter', `volume=${volume}`], {
    encoding: 'utf8',
  })
    .trim()
    .split(/\r?\n/)
    .filter(Boolean);
  if (!ids.length) return;
  const containers = JSON.parse(
    docker('docker', ['inspect', ...ids], { encoding: 'utf8' }),
  );
  if (
    containers.length !== 1 ||
    containers.some(
      (container) =>
        container.Config.Labels?.['com.docker.compose.project'] !== project ||
        container.Config.Labels?.['com.docker.compose.service'] !== 'db',
    )
  ) {
    throw new Error('DATABASE_VOLUME_ALREADY_IN_USE');
  }
  // This is a preflight safety check, not a lock against concurrent Docker users.
}
module.exports = { assertVolumeAvailable };
