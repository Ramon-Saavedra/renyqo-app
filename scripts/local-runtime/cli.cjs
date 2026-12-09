const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const dotenv = require('dotenv');
const { initialize, certificates, root } = require('./initialize.cjs');
const { diagnostic } = require('./config.cjs');

const [command, profile = 'development', ...flags] = process.argv.slice(2);
const flag = flags[0];
if (!/^[a-z0-9][a-z0-9-]{0,48}$/.test(profile))
  throw new Error('Invalid runtime profile');
const directory = path.join(root, '.local-runtime', profile);

async function main() {
  if (command === 'init') return initialize(profile, flag === '--isolated');
  if (command === 'restore')
    return require('./restore.cjs').restore(profile, flag);
  const config = dotenv.parse(
    fs.readFileSync(path.join(directory, 'compose.env')),
  );
  const isolated = config.LOCAL_DISPOSABLE === 'true';
  if (command === 'backup')
    return require('./backup.cjs').backup(directory, flag);
  const args = [
    'compose',
    '--env-file',
    path.join(directory, 'compose.env'),
    '-f',
    path.join(root, 'infra/local/compose.yml'),
  ];
  if (!isolated) args.push('-f', path.join(root, 'infra/local/host.yml'));
  const compose = (...parameters) =>
    execFileSync('docker', [...args, ...parameters], {
      cwd: root,
      stdio: 'inherit',
    });
  if (command === 'certificates') return certificates(profile, config);
  if (command === 'inventory')
    return require('./inventory.cjs').inventory(config, directory);
  if (command === 'build')
    return execFileSync(
      'docker',
      [
        'build',
        '--target',
        flag === '--migrate' ? 'migrate' : 'production',
        '-t',
        flag === '--migrate'
          ? config.LOCAL_MIGRATION_IMAGE
          : config.LOCAL_IMAGE,
        '--label',
        'io.renyqo.project=renyqo-app',
        '--label',
        `io.renyqo.run=${config.LOCAL_PROJECT}`,
        '--label',
        `io.renyqo.purpose=${config.LOCAL_PURPOSE}`,
        '--label',
        `io.renyqo.disposable=${config.LOCAL_DISPOSABLE}`,
        '-f',
        'Dockerfile',
        '.',
      ],
      { cwd: root, stdio: 'inherit' },
    );
  if (command === 'stop') return compose('stop', '--timeout', '15');
  if (command === 'unlock')
    return require('./startup-lock.cjs').unlock(
      config.LOCAL_DB_VOLUME,
      flag === '--confirm-idle',
    );
  if (command === 'api-unlock') {
    const env = require('./api-launcher.cjs').apiEnvironment(directory, config);
    return require('./startup-lock.cjs').unlock(
      `native-api:${env.PORT}`,
      flag === '--confirm-idle',
    );
  }
  if (['up', 'recover'].includes(command)) {
    return require('./startup-lock.cjs').withLock(
      config.LOCAL_DB_VOLUME,
      () => {
        require('./volume-guard.cjs').assertVolumeAvailable(
          config.LOCAL_DB_VOLUME,
          config.LOCAL_PROJECT,
        );
        return command === 'up'
          ? compose('up', '-d', '--wait', '--wait-timeout', '120')
          : compose(
              'up',
              '-d',
              '--wait',
              '--wait-timeout',
              '120',
              'readiness',
              'worker',
            );
      },
    );
  }
  if (command === 'health') {
    compose('ps', '--all');
    compose(
      'exec',
      '-T',
      'readiness',
      'node',
      'scripts/local-runtime/ready-client.cjs',
    );
    return compose(
      'exec',
      '-T',
      'worker',
      'node',
      'scripts/local-runtime/ready-client.cjs',
      'worker',
    );
  }
  if (command === 'api') {
    if (isolated)
      throw new Error('Native API launcher requires development profile');
    try {
      compose(
        'exec',
        '-T',
        'readiness',
        'node',
        'scripts/local-runtime/ready-client.cjs',
      );
    } catch {
      throw new Error(
        `Runtime unavailable. Run npm run local:runtime -- health ${profile}; if stopped, run npm run local:runtime -- up ${profile}.`,
      );
    }
    return require('./api-launcher.cjs').launchApi({
      root,
      directory,
      config,
      profile,
      watch: flags.includes('--watch'),
      debug: flags.includes('--debug'),
    });
  }
  throw new Error(
    'Use init, certificates, build, up, health, recover, api, stop, backup, restore, unlock or api-unlock',
  );
}
void main().catch((error) => {
  const operational =
    /^(RUNTIME_STARTUP_LOCKED|CONFIRM_NO_ORPHAN_STARTUP_REQUIRED|INCOMPLETE_LOCK_REQUIRES_MANUAL_REVIEW|INVALID_LOCK_OWNER|LOCK_OWNER_STILL_RUNNING|BACKUP_[A-Z_]+|RESTORE_DESTINATION_EXISTS|EXPLICIT_ABSOLUTE_BACKUP_PATH_REQUIRED)$/;
  // Docker's own diagnostics are already visible; never dump its environment or command arguments.
  console.error(
    error.status !== undefined
      ? 'Local runtime command failed; inspect the diagnostic above.'
      : operational.test(error.message) ||
          error.message.startsWith('Runtime unavailable.')
        ? error.message
        : diagnostic(error),
  );
  process.exitCode = 1;
});
