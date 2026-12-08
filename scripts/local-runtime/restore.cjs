const b = require('./backup-files.cjs');
const { randomUUID } = require('node:crypto');
const { withLock } = require('./startup-lock.cjs');
function verify(source) {
  let manifest;
  try {
    manifest = JSON.parse(
      b.fs.readFileSync(b.path.join(source, 'manifest.json')),
    );
  } catch (error) {
    throw new Error('BACKUP_MANIFEST_INCOMPLETE', { cause: error });
  }
  if (
    manifest.format !== 1 ||
    manifest.consistency !== 'stopped-clean-postgres' ||
    manifest.provider !== 'seaweedfs' ||
    manifest.postgresMajor !== 16 ||
    !manifest.database ||
    !manifest.databaseImage ||
    !manifest.storageImage ||
    !manifest.keyFingerprint ||
    !manifest.files
  )
    throw new Error('BACKUP_MANIFEST_INCOMPLETE');
  const required = [
    'postgres.tar',
    'documents.tar',
    ...b.files.map((f) => 'profile/' + f),
  ];
  const allowed = new Set([...required, 'profile/migration.env']);
  for (const file of required)
    if (!manifest.files[file]) throw new Error('BACKUP_MANIFEST_INCOMPLETE');
  for (const [file, evidence] of Object.entries(manifest.files)) {
    if (!allowed.has(file)) throw new Error('BACKUP_MANIFEST_INCOMPLETE');
    const absolute = b.path.join(source, file);
    if (!b.fs.existsSync(absolute)) throw new Error('BACKUP_COMPONENT_MISSING');
    if (
      !b.fs.lstatSync(absolute).isFile() ||
      evidence.bytes !== b.fs.statSync(absolute).size ||
      evidence.sha256 !== b.hash(absolute)
    )
      throw new Error('BACKUP_INTEGRITY_FAILED');
  }
  if (
    b.keyFingerprint(b.path.join(source, 'profile')) !== manifest.keyFingerprint
  )
    throw new Error('BACKUP_ENCRYPTION_KEY_INVALID');
  return manifest;
}
function restore(profile, source) {
  if (
    !source ||
    !b.path.isAbsolute(source) ||
    !/^[a-z0-9][a-z0-9-]{0,48}$/.test(profile)
  )
    throw new Error('EXPLICIT_ABSOLUTE_BACKUP_PATH_REQUIRED');
  const manifest = verify(source); // All components validated before allocation.
  const target = b.path.join(b.root, '.local-runtime', profile);
  if (b.fs.existsSync(target)) throw new Error('RESTORE_DESTINATION_EXISTS');
  const config = b.readEnv(b.path.join(source, 'profile', 'compose.env'));
  const project = `renyqo-val-${profile}`;
  const volumes = [`${project}-data`, `${project}-documents`];
  return withLock(volumes[0], () => {
    const existing = new Set(b.docker(['volume', 'ls', '-q']).split(/\r?\n/));
    if (
      volumes.some((v) => existing.has(v)) ||
      b.docker([
        'ps',
        '-aq',
        '--filter',
        `label=com.docker.compose.project=${project}`,
      ])
    )
      throw new Error('RESTORE_DESTINATION_EXISTS');
    if (
      b.inspect('image', 'postgres:16-alpine').Id !== manifest.databaseImage ||
      b.inspect('image', manifest.storageImage).Id !== manifest.storageImage
    )
      throw new Error('BACKUP_IMAGE_INCOMPATIBLE');
    // Inspect complete tar streams before creating volumes. Reject links and
    // special files as well as traversal: our cold archives need only dirs/files.
    for (const file of ['postgres.tar', 'documents.tar']) {
      const listing = b.archive(
        { ...config, LOCAL_PROJECT: project },
        null,
        source,
        file,
        false,
        true,
      );
      if (
        !listing ||
        listing
          .split('\n')
          .some(
            (line) =>
              !/^[-d]/.test(line) ||
              /(?:^|\s)\/(?!\s)/.test(line) ||
              /(?:^|\/)\.\.(?:\/|$)/.test(line),
          )
      )
        throw new Error('BACKUP_ARCHIVE_UNSAFE');
    }
    b.privateDirectory(target);
    const copied = Object.keys(manifest.files).filter(
      (f) => f.startsWith('profile/') && f !== 'profile/compose.env',
    );
    for (const file of copied) {
      const relative = file.slice('profile/'.length);
      b.fs.mkdirSync(b.path.dirname(b.path.join(target, relative)), {
        recursive: true,
        mode: 0o700,
      });
      b.fs.copyFileSync(
        b.path.join(source, file),
        b.path.join(target, relative),
        b.fs.constants.COPYFILE_EXCL,
      );
      b.fs.chmodSync(b.path.join(target, relative), 0o600);
    }
    Object.assign(config, {
      LOCAL_PROJECT: project,
      LOCAL_DIRECTORY: target.replaceAll('\\', '/'),
      LOCAL_PURPOSE: 'validation-restore',
      LOCAL_DISPOSABLE: 'true',
      LOCAL_DB_VOLUME: volumes[0],
      LOCAL_STORAGE_VOLUME: volumes[1],
    });
    b.writeEnv(b.path.join(target, 'compose.env'), config);
    // Native launcher remains disabled for this explicitly isolated destination.
    const api = b.readEnv(b.path.join(target, 'api.env'));
    const apiDatabase = new URL(api.DATABASE_URL);
    apiDatabase.hostname = 'db';
    apiDatabase.port = '5432';
    api.DATABASE_URL = apiDatabase.toString();
    api.NODE_EXTRA_CA_CERTS = b.path
      .join(target, 'certs', 'ca.crt')
      .replaceAll('\\', '/');
    b.fs.unlinkSync(b.path.join(target, 'api.env'));
    b.writeEnv(b.path.join(target, 'api.env'), api);
    if (!b.fs.existsSync(b.path.join(target, 'migration.env'))) {
      const verifier = b.readEnv(b.path.join(target, 'verifier.env'));
      b.writeEnv(b.path.join(target, 'migration.env'), {
        MIGRATION_DATABASE_URL: verifier.MIGRATION_DATABASE_URL,
        APPLICATION_DATABASE_URL: verifier.DATABASE_URL,
        DOCUMENT_WORKER_DATABASE_URL: verifier.DOCUMENT_WORKER_DATABASE_URL,
      });
    }
    b.fs.writeFileSync(
      b.path.join(target, 'manifest.json'),
      JSON.stringify(
        {
          project,
          isolated: true,
          status: 'restoring',
          sourceManifestSHA256: b.hash(b.path.join(source, 'manifest.json')),
          resources: [],
        },
        null,
        2,
      ),
      { mode: 0o600 },
    );
    const helperName = `${project}-restore-cert-permissions`;
    b.runHelper(
      config,
      helperName,
      [
        `type=bind,source=${b.path.join(target, 'certs')},target=/certs`,
        `type=bind,source=${b.path.join(target, 'storage.json')},target=/storage.json`,
      ],
      [
        'sh',
        '-c',
        'chown 1000:1000 /certs/server.key /storage.json && chmod 600 /certs/server.key /storage.json',
      ],
    );
    const allocation = randomUUID();
    for (const [index, volume] of volumes.entries()) {
      b.docker([
        'volume',
        'create',
        '--label',
        'io.renyqo.project=renyqo-app',
        '--label',
        `io.renyqo.run=${project}`,
        '--label',
        'io.renyqo.purpose=validation-restore',
        '--label',
        'io.renyqo.disposable=true',
        '--label',
        `io.renyqo.restore=${allocation}`,
        volume,
      ]);
      if (
        b.inspect('volume', volume).Labels?.['io.renyqo.restore'] !== allocation
      )
        throw new Error('RESTORE_DESTINATION_EXISTS');
      b.archive(
        config,
        volume,
        source,
        index === 0 ? 'postgres.tar' : 'documents.tar',
        true,
      );
    }
    console.log(
      'Restored into fresh isolated volumes; services remain stopped. Run up and verify health, roles, exact versions and authenticated access.',
    );
  });
}
module.exports = { verify, restore };
