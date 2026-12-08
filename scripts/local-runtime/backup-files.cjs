const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const dotenv = require('dotenv');
const { root } = require('./initialize.cjs');
const files = [
  'compose.env',
  'worker.env',
  'verifier.env',
  'api.env',
  'storage.env',
  'storage.json',
  'certs/ca.crt',
  'certs/ca.key',
  'certs/server.crt',
  'certs/server.key',
];
const docker = (args) =>
  execFileSync('docker', args, {
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: 240000,
    maxBuffer: 16 * 1024 * 1024,
  }).trim();
const inspect = (kind, name) => JSON.parse(docker([kind, 'inspect', name]))[0];
function hash(file) {
  const digest = createHash('sha256');
  const fd = fs.openSync(file, 'r');
  const chunk = Buffer.alloc(65536);
  try {
    let bytes;
    while ((bytes = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0)
      digest.update(chunk.subarray(0, bytes));
    return digest.digest('hex');
  } finally {
    fs.closeSync(fd);
  }
}
const readEnv = (file) => dotenv.parse(fs.readFileSync(file));
function writeEnv(file, env) {
  fs.writeFileSync(
    file,
    Object.entries(env)
      .map(([k, v]) => `${k}=${JSON.stringify(String(v))}`)
      .join('\n') + '\n',
    { mode: 0o600, flag: 'wx' },
  );
}
function privateDirectory(directory) {
  fs.mkdirSync(directory, { mode: 0o700 });
  if (process.platform === 'win32') {
    const sid = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        '[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
      ],
      { encoding: 'utf8' },
    ).trim();
    execFileSync(
      'icacls.exe',
      [
        directory,
        '/inheritance:r',
        '/grant:r',
        `*${sid}:(OI)(CI)F`,
        '*S-1-5-18:(OI)(CI)F',
      ],
      { stdio: 'pipe' },
    );
  }
}
function runHelper(config, name, mounts, command) {
  const args = [
    'create',
    '--rm',
    '--name',
    name,
    '--network',
    'none',
    '--tmpfs',
    '/var/lib/postgresql/data:rw,nosuid,nodev,noexec,size=1m',
    '--label',
    'io.renyqo.project=renyqo-app',
    '--label',
    `io.renyqo.run=${config.LOCAL_PROJECT}`,
    '--label',
    'io.renyqo.purpose=backup-transfer',
    '--label',
    'io.renyqo.disposable=true',
  ];
  for (const mount of mounts) args.push('--mount', mount);
  args.push(
    '--entrypoint',
    command[0],
    'postgres:16-alpine',
    ...command.slice(1),
  );
  const id = docker(args);
  const created = inspect('container', id);
  const volumes = created.Mounts.filter((m) => m.Type === 'volume').map(
    (m) => m.Name,
  );
  fs.appendFileSync(
    path.join(root, '.local-runtime', 'backup-transfers.jsonl'),
    JSON.stringify({
      name,
      id,
      project: config.LOCAL_PROJECT,
      removedOnExit: true,
      volumes,
    }) + '\n',
    { mode: 0o600 },
  );
  // Override the image's declared PGDATA VOLUME with tmpfs, so even helpers
  // without a data mount cannot allocate hidden anonymous volumes.
  if (
    volumes.some(
      (v) => ![config.LOCAL_DB_VOLUME, config.LOCAL_STORAGE_VOLUME].includes(v),
    )
  )
    throw new Error('BACKUP_ANONYMOUS_VOLUME_REFUSED');
  return docker(['start', '-a', id]);
}
function archive(
  config,
  volume,
  directory,
  file,
  restore = false,
  list = false,
) {
  if (!['postgres.tar', 'documents.tar'].includes(file))
    throw new Error('BACKUP_ARCHIVE_UNSAFE');
  const name = `${config.LOCAL_PROJECT}-${list ? 'inspect' : restore ? 'restore' : 'backup'}-${path.basename(file, '.tar')}`;
  const mounts = [
    `type=bind,source=${directory},target=/backup${restore || list ? ',readonly' : ''}`,
  ];
  if (!list)
    mounts.push(
      `type=volume,source=${volume},target=/data${restore ? '' : ',readonly'}`,
    );
  let command = [
    'tar',
    ...(list
      ? ['-tvf', `/backup/${file}`]
      : restore
        ? ['-xpf', `/backup/${file}`, '-C', '/data']
        : ['-cpf', `/backup/${file}`, '-C', '/data', '.']),
  ];
  if (!restore && !list) {
    const owner = `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`;
    const commands = ['set -eu'];
    if (file === 'postgres.tar') {
      mounts.push(
        `type=bind,source=${config.LOCAL_DIRECTORY},target=/profile,readonly`,
      );
      commands.push(
        "LC_ALL=C pg_controldata /data | grep -Eq '^Database cluster state:[[:space:]]+shut down$'",
        'mkdir -p /backup/profile/certs',
        `for file in ${files.join(' ')}; do cp -p "/profile/$file" "/backup/profile/$file"; done`,
        'if [ -f /profile/migration.env ]; then cp -p /profile/migration.env /backup/profile/migration.env; fi',
      );
    }
    commands.push(
      `tar -cpf /backup/${file} -C /data .`,
      `chown ${owner} /backup/${file}`,
      `chmod 600 /backup/${file}`,
    );
    if (file === 'postgres.tar')
      commands.push(
        `chown -R ${owner} /backup/profile`,
        'chmod 700 /backup/profile /backup/profile/certs',
      );
    command = ['sh', '-c', commands.join('; ')];
  }
  const output = runHelper(config, name, mounts, command);
  if (!restore && !list) fs.chmodSync(path.join(directory, file), 0o600);
  return output;
}
function assertStopped(config) {
  for (const volume of [config.LOCAL_DB_VOLUME, config.LOCAL_STORAGE_VOLUME]) {
    if (docker(['ps', '-q', '--filter', `volume=${volume}`]))
      throw new Error('BACKUP_REQUIRES_STOPPED_VOLUMES');
  }
  if (
    docker([
      'ps',
      '-q',
      '--filter',
      `label=com.docker.compose.project=${config.LOCAL_PROJECT}`,
    ])
  )
    throw new Error('BACKUP_REQUIRES_STOPPED_PROFILE');
}
function keyFingerprint(directory) {
  const key = readEnv(path.join(directory, 'storage.env')).WEED_S3_SSE_KEK;
  if (!/^[a-f0-9]{64}$/.test(key || ''))
    throw new Error('BACKUP_ENCRYPTION_KEY_INVALID');
  return createHash('sha256').update(key).digest('hex');
}
module.exports = {
  fs,
  path,
  root,
  files,
  docker,
  inspect,
  hash,
  readEnv,
  writeEnv,
  privateDirectory,
  archive,
  runHelper,
  assertStopped,
  keyFingerprint,
};
