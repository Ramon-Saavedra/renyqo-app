const b = require('./backup-files.cjs');
const { withLock } = require('./startup-lock.cjs');
function backup(profileDirectory, destination) {
  if (!destination || !b.path.isAbsolute(destination))
    throw new Error('EXPLICIT_ABSOLUTE_BACKUP_PATH_REQUIRED');
  const target = b.path.resolve(destination);
  const protectedRoot = b.path.join(b.root, '.tmp');
  if (target === protectedRoot || target.startsWith(protectedRoot + b.path.sep))
    throw new Error('BACKUP_DESTINATION_UNSAFE');
  const resolvedParent = b.fs.realpathSync(b.path.dirname(target));
  const resolvedTarget = b.path.join(resolvedParent, b.path.basename(target));
  if (
    (resolvedTarget === b.root ||
      resolvedTarget.startsWith(b.root + b.path.sep)) &&
    !resolvedTarget.startsWith(
      b.path.join(b.root, '.local-runtime') + b.path.sep,
    )
  )
    throw new Error('BACKUP_DESTINATION_UNSAFE');
  const config = b.readEnv(b.path.join(profileDirectory, 'compose.env'));
  if (
    b.fs.realpathSync(config.LOCAL_DIRECTORY) !==
    b.fs.realpathSync(profileDirectory)
  )
    throw new Error('BACKUP_PROFILE_INCOMPATIBLE');
  if (
    b.readEnv(b.path.join(profileDirectory, 'worker.env'))
      .LOCAL_STORAGE_PROVIDER !== 'seaweedfs'
  )
    throw new Error('BACKUP_PROFILE_INCOMPATIBLE');
  if (
    config.LOCAL_STORAGE_PROVIDER &&
    config.LOCAL_STORAGE_PROVIDER !== 'seaweedfs'
  )
    throw new Error('BACKUP_PROFILE_INCOMPATIBLE');
  if (!config.LOCAL_STORAGE_VOLUME || !config.LOCAL_DB_VOLUME)
    throw new Error('BACKUP_PROFILE_INCOMPATIBLE');
  return withLock(config.LOCAL_DB_VOLUME, () => {
    b.assertStopped(config);
    const db = b.inspect('container', `${config.LOCAL_PROJECT}-db-1`);
    const storage = b.inspect('container', `${config.LOCAL_PROJECT}-storage-1`);
    if (db.Config.Image !== 'postgres:16-alpine')
      throw new Error('BACKUP_IMAGE_INCOMPATIBLE');
    if (b.inspect('image', 'postgres:16-alpine').Id !== db.Image)
      throw new Error('BACKUP_IMAGE_INCOMPATIBLE');
    if (
      !db.Mounts.some((m) => m.Name === config.LOCAL_DB_VOLUME) ||
      !storage.Mounts.some((m) => m.Name === config.LOCAL_STORAGE_VOLUME)
    )
      throw new Error('BACKUP_PROFILE_INCOMPATIBLE');
    const keyFingerprint = b.keyFingerprint(profileDirectory);
    const paths = [...b.files];
    if (b.fs.existsSync(b.path.join(profileDirectory, 'migration.env')))
      paths.push('migration.env');
    b.privateDirectory(target); // Existing destinations are always refused.
    // On failure retain the incomplete archive for diagnosis, without a manifest.
    b.archive(config, config.LOCAL_DB_VOLUME, target, 'postgres.tar');
    b.archive(config, config.LOCAL_STORAGE_VOLUME, target, 'documents.tar');
    b.assertStopped(config);
    for (const file of paths)
      b.fs.chmodSync(b.path.join(target, 'profile', file), 0o600);
    if (b.keyFingerprint(b.path.join(target, 'profile')) !== keyFingerprint)
      throw new Error('BACKUP_ENCRYPTION_KEY_INVALID');
    const components = [
      'postgres.tar',
      'documents.tar',
      ...paths.map((f) => 'profile/' + f),
    ];
    const manifest = {
      format: 1,
      consistency: 'stopped-clean-postgres',
      provider: 'seaweedfs',
      postgresMajor: 16,
      createdAt: new Date().toISOString(),
      project: config.LOCAL_PROJECT,
      database: config.LOCAL_DB_NAME,
      keyFingerprint,
      databaseImage: db.Image,
      storageImage: storage.Image,
      files: Object.fromEntries(
        components.map((file) => [
          file,
          {
            sha256: b.hash(b.path.join(target, file)),
            bytes: b.fs.statSync(b.path.join(target, file)).size,
          },
        ]),
      ),
    };
    b.fs.writeFileSync(
      b.path.join(target, 'manifest.json'),
      JSON.stringify(manifest, null, 2),
      { mode: 0o600, flag: 'wx' },
    );
    console.log(
      'Coordinated cold backup complete; private manifest and integrity checksums written.',
    );
  });
}
module.exports = { backup };
