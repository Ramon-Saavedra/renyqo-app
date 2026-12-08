const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const os = require('node:os');

function location(
  volume,
  directory = path.join(os.homedir(), '.renyqo-runtime-locks'),
) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  // Volume names share one lock across checkouts/profiles on this host. Including
  // Docker context would permit an endpoint alias to bypass coordination.
  return path.join(
    directory,
    createHash('sha256').update(volume).digest('hex'),
  );
}
function acquire(volume, directory) {
  const lock = location(volume, directory);
  try {
    fs.mkdirSync(lock, { mode: 0o700 });
  } catch (error) {
    if (error.code === 'EEXIST')
      throw new Error('RUNTIME_STARTUP_LOCKED', { cause: error });
    throw error;
  }
  const token = `${randomUUID()}.json`;
  fs.writeFileSync(
    path.join(lock, token),
    JSON.stringify({ pid: process.pid }),
    {
      mode: 0o600,
      flag: 'wx',
    },
  );
  return () => {
    fs.unlinkSync(path.join(lock, token));
    fs.rmdirSync(lock);
  };
}
function withLock(volume, work, directory) {
  const release = acquire(volume, directory);
  try {
    return work();
  } finally {
    release();
  }
}
function unlock(volume, confirmedIdle, directory) {
  if (!confirmedIdle) throw new Error('CONFIRM_NO_ORPHAN_STARTUP_REQUIRED');
  const lock = location(volume, directory);
  const entries = fs.readdirSync(lock);
  if (entries.length !== 1 || !/^[a-f0-9-]+\.json$/.test(entries[0]))
    throw new Error('INCOMPLETE_LOCK_REQUIRES_MANUAL_REVIEW');
  const ownerFile = path.join(lock, entries[0]);
  const owner = JSON.parse(fs.readFileSync(ownerFile));
  if (!Number.isSafeInteger(owner.pid) || owner.pid < 1)
    throw new Error('INVALID_LOCK_OWNER');
  try {
    process.kill(owner.pid, 0);
    throw new Error('LOCK_OWNER_STILL_RUNNING');
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
  // Only one recovery invocation can unlink this immutable owner token. A loser
  // must fail here, before rmdir, so it cannot remove a new owner's directory.
  fs.unlinkSync(ownerFile);
  fs.rmdirSync(lock);
}
module.exports = { acquire, withLock, unlock, location };
