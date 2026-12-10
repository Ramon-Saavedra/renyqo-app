const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { createRequire } = require('node:module');
const fs = require('node:fs');
const dependencies = fs.existsSync('/app/package.json')
  ? createRequire('/app/package.json')
  : require;
const { WebSocket: WS, WebSocketServer } = createRequire(
  dependencies.resolve('engine.io'),
)('ws');
const { createGateway } = require('../../infra/cross-stack/gateway.cjs');
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
async function target(t) {
  const pending = deferred(),
    wsClosed = deferred();
  const server = http.createServer((req, res) => {
    if (req.url === '/held') {
      res.writeHead(200);
      res.write('before-');
      pending.resolve(res);
    } else res.end('ok');
  });
  const wss = new WebSocketServer({ server });
  wss.on('connection', (peer) => {
    peer.on('message', (data, binary) => peer.send(data, { binary }));
    peer.on('close', (code) => wsClosed.resolve(code));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    for (const peer of wss.clients) peer.terminate();
    wss.close();
    server.closeAllConnections();
    server.close();
  });
  return { port: server.address().port, pending, wsClosed };
}
function request(port, route = '/', agent) {
  return new Promise((resolve, reject) => {
    const req = http.get(
      { host: '127.0.0.1', port, path: route, agent },
      (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => resolve(body));
        res.on('error', reject);
      },
    );
    req.on('error', reject);
  });
}
async function connect(port) {
  const client = new WS(`ws://127.0.0.1:${port}/socket.io/`, {
    origin: 'https://test.invalid',
  });
  await once(client, 'open');
  return client;
}
async function refused(port) {
  await new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    socket.once('connect', () => {
      socket.destroy();
      reject(new Error('NEW_CONNECTION_ACCEPTED'));
    });
    socket.once('error', resolve);
  });
}
test(
  'drains active HTTP, idle keep-alive and bidirectional WS cleanly',
  { timeout: 5000 },
  async (t) => {
    const backend = await target(t),
      events = [];
    const gateway = createGateway({
      targets: [
        {
          port: 0,
          host: '127.0.0.1',
          targetPort: backend.port,
          websocket: true,
        },
      ],
      drainMs: 1000,
      deadlineMs: 2500,
      emit: (e) => events.push(e),
    });
    const [port] = await gateway.listen();
    t.after(() => gateway.shutdown('TEST_CLEANUP'));
    const agent = new http.Agent({ keepAlive: true });
    t.after(() => agent.destroy());
    assert.equal(await request(port, '/', agent), 'ok');
    const socket = Object.values(agent.freeSockets)[0][0];
    assert.equal(await request(port, '/', agent), 'ok');
    assert.equal(Object.values(agent.freeSockets)[0][0], socket);
    const idleClosed = once(socket, 'close');
    const client = await connect(port);
    t.after(() => client.terminate());
    const text = once(client, 'message');
    client.send('hello');
    assert.equal((await text)[0].toString(), 'hello');
    const binary = once(client, 'message');
    client.send(Buffer.from([0, 1, 255]));
    assert.deepEqual((await binary)[0], Buffer.from([0, 1, 255]));
    const response = request(port, '/held');
    const held = await backend.pending.promise;
    const wsClosed = once(client, 'close');
    const shutdown = gateway.shutdown('SIGTERM');
    assert.equal(gateway.shutdown('SIGINT'), shutdown);
    await refused(port);
    held.end('after');
    assert.equal(await response, 'before-after');
    assert.equal((await wsClosed)[0], 1001);
    assert.equal(await backend.wsClosed.promise, 1001);
    await idleClosed;
    const result = await shutdown;
    assert.equal(result.forcedSockets, 0);
    assert.equal(result.forcedWebSockets, 0);
    assert.equal(
      events.filter((e) => e.signal === 'GATEWAY_DRAIN_STARTED').length,
      1,
    );
    assert.equal(
      events.filter((e) => e.signal === 'GATEWAY_DRAIN_COMPLETE').length,
      1,
    );
  },
);
test(
  'bounds stalled HTTP and an uncooperative upgraded peer',
  { timeout: 5000 },
  async (t) => {
    const backend = await target(t);
    const gateway = createGateway({
      targets: [
        {
          port: 0,
          host: '127.0.0.1',
          targetPort: backend.port,
          websocket: true,
        },
      ],
      drainMs: 100,
      deadlineMs: 1500,
    });
    const [port] = await gateway.listen();
    t.after(() => gateway.shutdown('TEST_CLEANUP'));
    const client = await connect(port);
    client.pause();
    t.after(() => {
      client.resume();
      client.terminate();
    });
    const response = request(port, '/held').then(
      () => 'complete',
      () => 'aborted',
    );
    await backend.pending.promise;
    const result = await gateway.shutdown('SIGINT');
    assert.equal(await response, 'aborted');
    assert.ok(result.durationMs >= 90 && result.durationMs < 1500);
    assert.ok(result.forcedSockets > 0 && result.forcedWebSockets > 0);
    assert.equal(
      result.remainingSockets +
        result.remainingRequests +
        result.remainingWebSockets,
      0,
    );
  },
);
test(
  'startup listen failure exits nonzero instead of claiming graceful success',
  { timeout: 5000 },
  async (t) => {
    const backend = await target(t);
    const child = fork(path.join(__dirname, 'fixtures/gateway-child.cjs'), {
      env: {
        ...process.env,
        GATEWAY_TEST_UPSTREAM: String(backend.port),
        GATEWAY_TEST_PORT: '-1',
      },
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    t.after(() => {
      if (child.exitCode === null) child.kill('SIGKILL');
    });
    assert.deepEqual(await once(child, 'exit'), [1, null]);
  },
);
for (const signal of ['SIGTERM', 'SIGINT'])
  test(
    `Linux process handles repeated ${signal} with active connections`,
    { skip: process.platform === 'win32', timeout: 8000 },
    async (t) => {
      const backend = await target(t);
      const child = fork(path.join(__dirname, 'fixtures/gateway-child.cjs'), {
        env: { ...process.env, GATEWAY_TEST_UPSTREAM: String(backend.port) },
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      });
      t.after(() => {
        if (child.exitCode === null) child.kill('SIGKILL');
      });
      const events = [],
        ready = deferred(),
        draining = deferred();
      child.on('message', (event) => {
        events.push(event);
        if (event.signal === 'TEST_READY') ready.resolve(event.port);
        if (event.signal === 'GATEWAY_DRAIN_STARTED') draining.resolve();
      });
      child.stderr.resume();
      const exit = once(child, 'exit');
      const port = await ready.promise,
        client = await connect(port);
      t.after(() => client.terminate());
      const response = request(port, '/held'),
        held = await backend.pending.promise;
      const closed = once(client, 'close');
      child.kill(signal);
      await draining.promise;
      child.kill(signal === 'SIGTERM' ? 'SIGINT' : 'SIGTERM');
      held.end('after');
      assert.equal(await response, 'before-after');
      assert.equal((await closed)[0], 1001);
      assert.deepEqual(await exit, [0, null]);
      assert.equal(
        events.filter((e) => e.signal === 'GATEWAY_DRAIN_COMPLETE').length,
        1,
      );
      assert.equal(
        events.find((e) => e.signal === 'GATEWAY_DRAIN_COMPLETE').forcedSockets,
        0,
      );
    },
  );
