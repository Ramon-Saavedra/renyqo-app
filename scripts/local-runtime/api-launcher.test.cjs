const { test: nodeTest } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tls = require('node:tls');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const {
  apiEnvironment,
  assertPortAvailable,
  stopChild,
  createReloadController,
} = require('./api-launcher.cjs');
const { serializeEnv } = require('./env-file.cjs');

nodeTest(
  'rapid builds coalesce, failed builds cancel queued reloads, and shutdown stays serial',
  async () => {
    let release,
      blocked = false,
      active = 0,
      maximum = 0;
    const starts = [];
    const queue = createReloadController({
      stop: async () => {
        if (blocked)
          await new Promise((resolve) => {
            release = resolve;
          });
        active = 0;
      },
      start: (entry) => {
        active++;
        maximum = Math.max(maximum, active);
        starts.push(entry);
      },
      onError: (error) => {
        throw error;
      },
    });
    queue.accept('working');
    await queue.idle();
    // A failure before shutdown begins must leave the working API untouched.
    queue.accept('cancelled');
    queue.invalidate();
    await queue.idle();
    assert.deepEqual(starts, ['working']);
    blocked = true;
    queue.accept('superseded');
    await new Promise((resolve) => setImmediate(resolve));
    queue.accept('also superseded');
    queue.accept('latest');
    release();
    blocked = false;
    await queue.idle();
    assert.deepEqual(starts, ['working', 'latest']);
    blocked = true;
    queue.accept('invalidated while stopping');
    await new Promise((resolve) => setImmediate(resolve));
    queue.invalidate();
    release();
    blocked = false;
    await queue.idle();
    assert.deepEqual(starts, ['working', 'latest', 'latest']);
    assert.equal(maximum, 1);
    await queue.close();
    assert.equal(active, 0);
  },
);

nodeTest(
  'API profile excludes ambient secrets/options and rejects unsafe profile overrides',
  () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'renyqo-api-env-'));
    try {
      const ca = path.join(directory, 'ca.crt');
      fs.writeFileSync(ca, tls.rootCertificates[0]);
      const profile = {
        NODE_ENV: 'development',
        PORT: '3000',
        DATABASE_URL: 'postgresql://api:synthetic@localhost:5433/renyqo_dev',
        NODE_EXTRA_CA_CERTS: ca,
        AWS_ACCESS_KEY_ID: 'renyqo-local-0123456789abcdef',
        AWS_SECRET_ACCESS_KEY: 'a'.repeat(64),
        AWS_ENDPOINT_URL_S3: 'https://127.0.0.1:4567',
        LOCAL_S3_ENDPOINT: 'https://127.0.0.1:4567',
      };
      const config = { LOCAL_DISPOSABLE: 'false', LOCAL_STORAGE_PORT: '4567' };
      const write = (value) =>
        fs.writeFileSync(path.join(directory, 'api.env'), serializeEnv(value));
      write(profile);
      const env = apiEnvironment(directory, config, {
        PATH: 'synthetic-path',
        DATABASE_URL: 'ambient-admin',
        MIGRATION_DATABASE_URL: 'ambient-admin',
        DOCUMENT_WORKER_DATABASE_URL: 'ambient-worker',
        AWS_SECRET_ACCESS_KEY: 'ambient',
        NODE_EXTRA_CA_CERTS: 'obsolete',
        NODE_OPTIONS: '--require obsolete',
        NODE_TLS_REJECT_UNAUTHORIZED: '0',
      });
      assert.equal(env.DATABASE_URL, profile.DATABASE_URL);
      assert.equal(env.AWS_SECRET_ACCESS_KEY, profile.AWS_SECRET_ACCESS_KEY);
      assert.equal(env.NODE_EXTRA_CA_CERTS, ca);
      assert.equal(env.PATH, 'synthetic-path');
      for (const key of [
        'MIGRATION_DATABASE_URL',
        'DOCUMENT_WORKER_DATABASE_URL',
        'NODE_OPTIONS',
        'NODE_TLS_REJECT_UNAUTHORIZED',
      ])
        assert.equal(env[key], undefined);
      for (const patch of [
        { AWS_ENDPOINT_URL_S3: 'https://127.0.0.1:4566' },
        { MIGRATION_DATABASE_URL: 'private' },
        { DOCUMENT_WORKER_DATABASE_URL: 'private' },
        { NODE_OPTIONS: '--require private' },
        { NODE_TLS_REJECT_UNAUTHORIZED: '0' },
        { NODE_EXTRA_CA_CERTS: 'relative.crt' },
        { DATABASE_URL: 'postgresql://api:private@cloud:5433/renyqo_dev' },
      ]) {
        write({ ...profile, ...patch });
        assert.throws(() => apiEnvironment(directory, config), {
          message: 'API_CONFIGURATION_INVALID',
        });
      }
      write(profile);
      fs.writeFileSync(
        path.join(directory, '.env'),
        'MIGRATION_DATABASE_URL=private',
      );
      assert.throws(
        () => apiEnvironment(directory, config),
        /API_CONFIGURATION_INVALID/,
      );
    } finally {
      fs.rmSync(directory, { recursive: true });
    }
  },
);

nodeTest(
  'occupied API port is rejected before starting a second API',
  async () => {
    const server = net.createServer();
    server.listen(0);
    await once(server, 'listening');
    try {
      await assert.rejects(
        assertPortAvailable(server.address().port),
        /API_PORT_IN_USE/,
      );
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  },
);

nodeTest(
  'reload waits for the child to finish its graceful IPC shutdown',
  async () => {
    const child = spawn(
      process.execPath,
      [
        '-e',
        `process.on('message',m=>{if(m==='shutdown')setTimeout(()=>{console.log('closed');process.exit(0)},100)});console.log('ready');`,
      ],
      { stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true },
    );
    await once(child.stdout, 'data');
    let output = '';
    child.stdout.on('data', (data) => (output += data));
    try {
      await stopChild(child);
      assert.equal(child.exitCode, 0);
      assert.match(output, /closed/);
    } finally {
      if (child.exitCode === null) child.kill();
    }
  },
);

nodeTest(
  'API child shuts down when its supervisor IPC connection disappears',
  async () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'renyqo-api-disconnect-'),
    );
    let child;
    try {
      const scripts = path.join(directory, 'scripts', 'local-runtime');
      fs.mkdirSync(scripts, { recursive: true });
      fs.mkdirSync(path.join(directory, 'dist'));
      fs.copyFileSync(
        path.join(__dirname, 'api-process.cjs'),
        path.join(scripts, 'api-process.cjs'),
      );
      fs.writeFileSync(
        path.join(scripts, 'config.cjs'),
        'exports.diagnostic=()=>"redacted";',
      );
      fs.writeFileSync(
        path.join(directory, 'dist', 'main.js'),
        `const timer=setInterval(()=>{},1000);process.on('SIGTERM',()=>{clearInterval(timer);console.log('graceful');});console.log('ready');`,
      );
      child = spawn(process.execPath, [path.join(scripts, 'api-process.cjs')], {
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        windowsHide: true,
      });
      await once(child.stdout, 'data');
      let output = '';
      child.stdout.on('data', (data) => (output += data));
      const exited = once(child, 'exit');
      child.disconnect();
      await exited;
      assert.equal(child.exitCode, 0);
      assert.match(output, /graceful/);
    } finally {
      if (child && child.exitCode === null) {
        child.kill();
        await once(child, 'exit');
      }
      fs.rmSync(directory, { recursive: true });
    }
  },
);
