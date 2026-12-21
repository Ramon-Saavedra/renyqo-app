const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { once } = require('node:events');
const {
  createClientProxy,
} = require('../../infra/cross-stack/client-proxy.cjs');
async function setup(t) {
  const target = net.createServer((socket) => socket.pipe(socket));
  target.listen(0, '127.0.0.1');
  await once(target, 'listening');
  const proxy = createClientProxy({
    host: '127.0.0.1',
    ports: [target.address().port],
  });
  proxy.server.listen(0, '127.0.0.1');
  await once(proxy.server, 'listening');
  t.after(async () => {
    await proxy.stop();
    target.close();
  });
  const connect = () => net.connect(proxy.server.address().port, '127.0.0.1');
  return { proxy, target, connect };
}
test('CONNECT tunnels bytes unchanged to the fixed destination and drains upgraded sockets', async (t) => {
  const { proxy, target, connect } = await setup(t),
    socket = connect();
  await once(socket, 'connect');
  socket.write(
    `CONNECT cross-stack.test:${target.address().port} HTTP/1.1\r\nHost: cross-stack.test\r\n\r\n`,
  );
  assert.match(
    String((await once(socket, 'data'))[0]),
    /200 Connection Established/,
  );
  socket.write('opaque TLS bytes');
  assert.equal(String((await once(socket, 'data'))[0]), 'opaque TLS bytes');
  const closed = once(socket, 'close');
  const first = proxy.stop();
  assert.equal(proxy.stop(), first);
  await first;
  await closed;
});
test('external hosts and unexpected ports cannot use the isolated proxy', async (t) => {
  const { target, connect } = await setup(t);
  for (const destination of [
    `example.com:${target.address().port}`,
    'cross-stack.test:443',
  ]) {
    const socket = connect();
    await once(socket, 'connect');
    socket.write(`CONNECT ${destination} HTTP/1.1\r\n\r\n`);
    assert.match(String((await once(socket, 'data'))[0]), /403 Forbidden/);
    socket.destroy();
  }
});
