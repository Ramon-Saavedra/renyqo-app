// Validation-only HTTPS proxy. Reuse Engine.IO's installed, lockfile-pinned ws.
const https = require('node:https');
const http = require('node:http');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const dependencies = fs.existsSync('/app/package.json')
  ? createRequire('/app/package.json')
  : require;
const { WebSocket: WS, WebSocketServer } = createRequire(
  dependencies.resolve('engine.io'),
)('ws');

function createGateway({
  tls,
  targets,
  drainMs = 5000,
  deadlineMs = 8000,
  emit = () => {},
}) {
  if (!(drainMs > 0 && deadlineMs > drainMs && deadlineMs < 15000))
    throw new Error('INVALID_DRAIN_BUDGET');
  const sockets = new Set(),
    requests = new Set(),
    responses = new Set(),
    peers = new Set();
  const activeResponses = new Map();
  let draining = false,
    settled = false,
    promise,
    resolveDrain,
    rejectDrain,
    graceTimer,
    deadlineTimer,
    started;
  let closedServers = 0,
    forcedSockets = 0,
    forcedWebSockets = 0;
  const servers = [];
  const wsServers = [];
  function complete() {
    if (
      settled ||
      !draining ||
      closedServers !== servers.length ||
      sockets.size ||
      requests.size ||
      peers.size
    )
      return;
    settled = true;
    clearTimeout(graceTimer);
    clearTimeout(deadlineTimer);
    const result = {
      signal: 'GATEWAY_DRAIN_COMPLETE',
      durationMs: Date.now() - started,
      forcedSockets,
      forcedWebSockets,
      remainingSockets: sockets.size,
      remainingRequests: requests.size,
      remainingWebSockets: peers.size,
    };
    emit(result);
    resolveDrain(result);
  }
  function trackPeer(peer) {
    peers.add(peer);
    peer.on('error', () => {});
    peer.once('close', () => {
      peers.delete(peer);
      complete();
    });
    return peer;
  }
  const closePeer = (peer, code = 1001, reason = 'Gateway shutting down') => {
    if (peer.readyState === WS.CONNECTING) peer.terminate();
    else if (peer.readyState === WS.OPEN) peer.close(code, reason);
  };
  for (const target of targets) {
    const listener = (req, res) => {
      if (draining) {
        res.writeHead(503, { Connection: 'close' });
        res.end();
        return;
      }
      responses.add(res);
      const downstream = req.socket;
      activeResponses.set(
        downstream,
        (activeResponses.get(downstream) || 0) + 1,
      );
      let responseDone = false;
      const finishResponse = () => {
        if (responseDone) return;
        responseDone = true;
        const remaining = activeResponses.get(downstream) - 1;
        if (remaining) activeResponses.set(downstream, remaining);
        else {
          activeResponses.delete(downstream);
          // Node 22 may retain a connection whose keep-alive headers were already
          // sent. End it only after every admitted response has flushed.
          if (draining && !downstream.destroyed) downstream.end();
        }
      };
      res.once('finish', finishResponse);
      res.once('close', finishResponse);
      res.once('close', () => {
        responses.delete(res);
        complete();
      });
      const upstream = http.request(
        {
          hostname: target.host,
          port: target.targetPort,
          path: req.url,
          method: req.method,
          agent: false,
          headers: {
            ...req.headers,
            connection: 'close',
            'x-forwarded-proto': tls ? 'https' : 'http',
            'x-forwarded-for': req.socket.remoteAddress,
            'x-forwarded-host': req.headers.host,
          },
        },
        (response) => {
          const headers = { ...response.headers };
          delete headers.connection;
          delete headers['keep-alive'];
          if (draining) headers.connection = 'close';
          res.writeHead(response.statusCode, headers);
          response.pipe(res);
          response.on('error', () => res.destroy());
        },
      );
      requests.add(upstream);
      upstream.once('close', () => {
        requests.delete(upstream);
        complete();
      });
      upstream.on('error', () => {
        if (!res.headersSent) res.writeHead(502);
        res.end();
      });
      req.on('aborted', () => upstream.destroy());
      res.once('close', () => {
        if (!res.writableFinished) upstream.destroy();
      });
      req.pipe(upstream);
    };
    const server = tls
      ? https.createServer(tls, listener)
      : http.createServer(listener);
    servers.push(server);
    server.on('connection', (socket) => {
      sockets.add(socket);
      socket.once('close', () => {
        sockets.delete(socket);
        complete();
      });
      if (draining) socket.destroy();
    });
    const wss = new WebSocketServer({
      noServer: true,
      clientTracking: false,
      perMessageDeflate: false,
    });
    wsServers.push(wss);
    server.on('upgrade', (req, socket, head) => {
      if (draining) {
        socket.end(
          'HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n',
        );
        return;
      }
      if (!target.websocket || !req.url.startsWith('/socket.io/')) {
        socket.destroy();
        return;
      }
      const upstream = trackPeer(
        new WS(`ws://${target.host}:${target.targetPort}${req.url}`, {
          headers: {
            origin: req.headers.origin || '',
            cookie: req.headers.cookie || '',
            'x-forwarded-proto': tls ? 'https' : 'http',
            'x-forwarded-for': socket.remoteAddress,
          },
          handshakeTimeout: 3000,
          perMessageDeflate: false,
          maxPayload: 1024 * 1024,
        }),
      );
      let client;
      socket.once('close', () => {
        if (!client) closePeer(upstream);
      });
      upstream.once('error', () => {
        if (!client) socket.destroy();
      });
      upstream.once('open', () => {
        if (draining || socket.destroyed) {
          closePeer(upstream);
          socket.destroy();
          return;
        }
        wss.handleUpgrade(req, socket, head, (peer) => {
          client = trackPeer(peer);
          const relay = (from, to) =>
            from.on('message', (data, binary) => {
              if (draining || to.readyState !== WS.OPEN) return;
              from.pause();
              to.send(data, { binary }, (error) => {
                if (error) closePeer(from);
                from.resume();
              });
            });
          relay(client, upstream);
          relay(upstream, client);
          const propagateClose = (peer, code, reason) => {
            const valid =
              (code >= 1000 &&
                code <= 1014 &&
                ![1004, 1005, 1006].includes(code)) ||
              (code >= 3000 && code <= 4999);
            closePeer(
              peer,
              valid ? code : 1001,
              valid ? reason : 'Peer disconnected',
            );
          };
          client.once('close', (code, reason) =>
            propagateClose(upstream, code, reason),
          );
          upstream.once('close', (code, reason) =>
            propagateClose(client, code, reason),
          );
        });
      });
    });
  }
  async function listen() {
    await Promise.all(
      servers.map(
        (server, index) =>
          new Promise((resolve, reject) => {
            server.once('error', reject);
            server.listen(targets[index].port, '0.0.0.0', resolve);
          }),
      ),
    );
    return servers.map((server) => server.address().port);
  }
  function shutdown(reason) {
    if (promise) return promise;
    started = Date.now();
    draining = true;
    promise = new Promise((resolve, reject) => {
      resolveDrain = resolve;
      rejectDrain = reject;
    });
    emit({
      signal: 'GATEWAY_DRAIN_STARTED',
      reason,
      sockets: sockets.size,
      requests: requests.size,
      webSockets: peers.size,
    });
    // Keep these timers referenced: even a stalled TLS handshake must be bounded.
    graceTimer = setTimeout(() => {
      forcedSockets = sockets.size;
      forcedWebSockets = peers.size;
      for (const request of requests) request.destroy();
      for (const peer of peers) peer.terminate();
      for (const socket of sockets) socket.destroy();
      emit({
        signal: 'GATEWAY_DRAIN_BUDGET_EXPIRED',
        forcedSockets,
        forcedWebSockets,
      });
      complete();
    }, drainMs);
    deadlineTimer = setTimeout(() => {
      settled = true;
      clearTimeout(graceTimer);
      emit({
        signal: 'GATEWAY_DRAIN_INCOMPLETE',
        durationMs: Date.now() - started,
      });
      rejectDrain(new Error('GATEWAY_DRAIN_INCOMPLETE'));
    }, deadlineMs);
    for (const response of responses) {
      response.shouldKeepAlive = false;
      if (!response.headersSent) response.setHeader('Connection', 'close');
    }
    for (const server of servers) {
      server.close(() => {
        closedServers++;
        complete();
      });
      server.closeIdleConnections();
    }
    for (const peer of peers) closePeer(peer);
    for (const wss of wsServers) wss.close();
    complete();
    return promise;
  }
  return { listen, shutdown };
}
function runGateway(options) {
  const emit = options.emit || ((event) => console.log(JSON.stringify(event)));
  const gateway = createGateway({ ...options, emit });
  let stopping;
  const stop = (reason) => {
    if (stopping) return;
    stopping = gateway.shutdown(reason).then(
      () => {
        process.exitCode = 0;
      },
      () => process.exit(1),
    );
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  const ready = gateway.listen().catch(async () => {
    emit({ signal: 'GATEWAY_START_FAILED' });
    try {
      await gateway.shutdown('STARTUP_FAILURE');
    } finally {
      process.exitCode = 1;
    }
    throw new Error('GATEWAY_START_FAILED');
  });
  return { ...gateway, ready };
}
if (require.main === module) {
  runGateway({
    tls: {
      cert: fs.readFileSync('/certs/server.crt'),
      key: fs.readFileSync('/certs/server.key'),
    },
    targets: [
      { port: 3443, host: 'frontend', targetPort: 3000 },
      { port: 3444, host: 'api', targetPort: 3000, websocket: true },
    ],
  }).ready.catch(() => {});
}
module.exports = { createGateway, runGateway };
