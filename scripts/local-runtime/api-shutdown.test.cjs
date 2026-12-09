const { test: nodeTest } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const {
  stopChild,
  createReloadController,
  assertPortAvailable,
} = require('./api-launcher.cjs');
const { acquire, unlock } = require('./startup-lock.cjs');

const exited = (child) => child.exitCode !== null || child.signalCode !== null;
const assertDead = (child) => {
  assert(exited(child));
  assert.throws(() => process.kill(child.pid, 0), { code: 'ESRCH' });
};

nodeTest(
  'SIGKILL bounds an unresponsive event loop and leaves another process alive',
  { timeout: 10000 },
  async () => {
    const options = {
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      windowsHide: true,
    };
    const unrelated = spawn(
      process.execPath,
      [
        '-e',
        "process.on('message',()=>process.exit(0));process.send('ready');",
      ],
      options,
    );
    const child = spawn(
      process.execPath,
      [
        '-e',
        "process.on('SIGTERM',()=>{});process.on('message',()=>{process.send('hung');while(true){}});process.send('ready');",
      ],
      options,
    );
    try {
      await Promise.all([once(unrelated, 'message'), once(child, 'message')]);
      const messages = [];
      child.on('message', (message) => messages.push(message));
      const started = Date.now();
      await stopChild(child, 100, 1000);
      assert(Date.now() - started < 2500);
      assert(messages.includes('hung'));
      assert.equal(child.signalCode, 'SIGKILL');
      assertDead(child);
      assert.equal(exited(unrelated), false);
      process.kill(unrelated.pid, 0);
    } finally {
      await stopChild(child, 20, 1000);
      await stopChild(unrelated, 100, 1000);
    }
  },
);

function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'renyqo-hung-api-'));
  const scripts = path.join(directory, 'scripts', 'local-runtime');
  fs.mkdirSync(scripts, { recursive: true });
  fs.mkdirSync(path.join(directory, 'dist'));
  const wrapper = path.join(scripts, 'api-process.cjs');
  fs.copyFileSync(path.join(__dirname, 'api-process.cjs'), wrapper);
  fs.writeFileSync(
    path.join(scripts, 'config.cjs'),
    'exports.diagnostic=()=>"redacted";',
  );
  fs.writeFileSync(
    path.join(directory, 'dist', 'main.js'),
    `
      const {NestFactory}=require('@nestjs/core');
      const {Module,Controller,Get}=require('@nestjs/common');
      class TestController { index(){return 'api';} }
      Controller()(TestController);
      Get()(TestController.prototype,'index',Object.getOwnPropertyDescriptor(TestController.prototype,'index'));
      class TestModule {}
      Module({controllers:[TestController],providers:[{provide:'ShutdownHook',useValue:{onModuleDestroy(){
        process.send('shutdown-hook-started');
        if(process.env.TEST_HANG==='1') return new Promise(()=>{});
      }}}]})(TestModule);
      (async()=>{
        const app=await NestFactory.create(TestModule,{logger:false});
        app.enableShutdownHooks();
        await app.listen(Number(process.env.TEST_API_PORT||0),'127.0.0.1');
        process.send({port:app.getHttpServer().address().port});
      })();
  `,
  );
  return {
    directory,
    spawn(port, hung) {
      return spawn(process.execPath, [wrapper], {
        env: {
          ...process.env,
          TEST_API_PORT: String(port),
          TEST_HANG: hung ? '1' : '0',
          NODE_PATH: path.resolve(
            path.dirname(require.resolve('@nestjs/core/package.json')),
            '../..',
          ),
        },
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
        windowsHide: true,
      });
    },
    remove() {
      assert.equal(path.dirname(directory), os.tmpdir());
      fs.rmSync(directory, { recursive: true });
    },
  };
}

nodeTest(
  'hung Nest hook is killed before reload; lock is retained until exit and a subsequent startup succeeds',
  { timeout: 10000 },
  async () => {
    const f = fixture();
    let child,
      ready,
      port = 0,
      release;
    const children = [],
      messages = [];
    const queue = createReloadController({
      stop: () => stopChild(child, 100, 1000),
      start: (entry) => {
        if (child) assertDead(child);
        child = f.spawn(port, entry === 'hung');
        children.push(child);
        child.on('message', (message) => messages.push(message));
        ready = once(child, 'message');
      },
      onError: (error) => {
        throw error;
      },
    });
    try {
      queue.accept('hung');
      await queue.idle();
      port = (await ready)[0].port;
      const lock = `native-api:${port}`,
        locks = path.join(f.directory, 'locks');
      release = acquire(lock, locks);
      queue.accept('healthy');
      assert.throws(() => acquire(lock, locks), /RUNTIME_STARTUP_LOCKED/);
      assert.throws(
        () => unlock(lock, true, locks),
        /LOCK_OWNER_STILL_RUNNING/,
      );
      await queue.idle();
      await ready;
      assert(messages.includes('shutdown-hook-started'));
      assert.equal(children[0].signalCode, 'SIGKILL');
      assertDead(children[0]);
      assert.equal(
        await (await fetch(`http://127.0.0.1:${port}`)).text(),
        'api',
      );
      await queue.close();
      assertDead(child);
      await assertPortAvailable(port);
      release();
      release = undefined;
      // The released lock and the exact same listening port must both be reusable.
      release = acquire(lock, locks);
      child = f.spawn(port, false);
      children.push(child);
      await once(child, 'message');
      assert.equal(
        await (await fetch(`http://127.0.0.1:${port}`)).text(),
        'api',
      );
      await stopChild(child, 100, 1000);
      children.forEach(assertDead);
      release();
      release = undefined;
    } finally {
      await queue.close();
      for (const owned of children) await stopChild(owned, 20, 1000);
      release?.();
      f.remove();
    }
  },
);

nodeTest(
  'failed force kill has a confirmation deadline and cannot release the lock or start a replacement',
  { timeout: 10000 },
  async (t) => {
    const f = fixture();
    const child = f.spawn(0, true);
    let release, mock;
    try {
      const port = (await once(child, 'message'))[0].port;
      const lock = `native-api:${port}`,
        locks = path.join(f.directory, 'locks');
      release = acquire(lock, locks);
      let replacementStarted = false;
      mock = t.mock.method(child, 'kill', (signal) => {
        assert.equal(signal, 'SIGKILL');
        child.emit(
          'error',
          Object.assign(new Error('synthetic denial'), { code: 'EPERM' }),
        );
        return false;
      });
      const started = Date.now();
      await assert.rejects(
        stopChild(child, 30, 50).then(() => {
          release();
          release = undefined;
          replacementStarted = true;
        }),
        /API_TERMINATION_UNCONFIRMED/,
      );
      assert(Date.now() - started < 2000);
      assert.equal(replacementStarted, false);
      assert.equal(exited(child), false);
      assert.throws(() => acquire(lock, locks), /RUNTIME_STARTUP_LOCKED/);
      assert.throws(
        () => unlock(lock, true, locks),
        /LOCK_OWNER_STILL_RUNNING/,
      );
      mock.mock.restore();
      mock = undefined;
      await stopChild(child, 20, 1000);
      assertDead(child);
      release();
      release = undefined;
      const recovered = acquire(lock, locks);
      recovered();
    } finally {
      mock?.mock.restore();
      await stopChild(child, 20, 1000);
      release?.();
      f.remove();
    }
  },
);
