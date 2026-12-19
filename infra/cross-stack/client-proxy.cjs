// Isolated browser clients get genuine Docker source addresses. TLS and headers
// pass unchanged; this is not an authentication or forwarded-header override.
const http = require('node:http');
const net = require('node:net');

function createClientProxy({ host = 'gateway', ports = [3443, 3444] } = {}) {
  const sockets = new Set();
  let stopping = false;
  let drained = () => {};
  const server = http.createServer((_req, res) => {
    res.writeHead(405).end();
  });
  const track = (socket) => {
    sockets.add(socket);
    socket.once('close', () => {
      sockets.delete(socket);
      drained();
    });
    socket.on('error', () => socket.destroy());
    return socket;
  };
  server.on('connection', track);
  server.on('connect', (req, downstream, head) => {
    const destination = /^cross-stack\.test:(\d+)$/.exec(req.url || '');
    if (stopping || !destination || !ports.includes(Number(destination[1]))) {
      downstream.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    const upstream = track(net.connect(Number(destination[1]), host));
    upstream.once('connect', () => {
      if (downstream.destroyed) return upstream.destroy();
      downstream.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      downstream.pipe(upstream).pipe(downstream);
    });
    downstream.once('close', () => upstream.destroy());
    upstream.once('close', () => downstream.destroy());
  });
  let shutdown;
  function stop() {
    if (shutdown) return shutdown;
    stopping = true;
    shutdown = new Promise((resolve) => {
      let closed = false;
      const deadline = setTimeout(() => {
        for (const socket of sockets) socket.destroy();
      }, 2000);
      drained = () => {
        if (closed && !sockets.size) {
          clearTimeout(deadline);
          resolve();
        }
      };
      server.close(() => {
        closed = true;
        drained();
      });
      for (const socket of sockets) socket.end();
    });
    return shutdown;
  }
  return { server, stop };
}
if (require.main === module) {
  const proxy = createClientProxy();
  proxy.server.listen(3128, '0.0.0.0');
  for (const signal of ['SIGTERM', 'SIGINT'])
    process.on(signal, () => {
      void proxy.stop().then(() => {
        process.exitCode = 0;
      });
    });
}
module.exports = { createClientProxy };
