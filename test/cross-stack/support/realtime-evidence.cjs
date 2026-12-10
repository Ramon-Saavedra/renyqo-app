const supported = new Set([
  'application.lifecycle.changed',
  'application.viewing.changed',
]);
function capture(page) {
  const evidence = {
    events: [],
    domainEvents: [],
    refetches: [],
    connected: false,
    transports: [],
  };
  const sockets = new Set();
  page.on('websocket', (socket) => {
    if (!socket.url().startsWith('wss://cross-stack.test:3444/socket.io/'))
      return;
    require('./realtime-admission.cjs').record();
    const transport = { openedAt: new Date().toISOString() };
    evidence.transports.push(transport);
    socket.on('socketerror', (error) => {
      transport.error = String(error);
    });
    socket.on('framereceived', ({ payload }) => {
      const frame = String(payload);
      if (frame.startsWith('40/realtime,')) {
        sockets.add(socket);
        evidence.connected = true;
        transport.connectedAt = new Date().toISOString();
      }
      if (!frame.startsWith('42/realtime,')) return;
      try {
        const [name, event] = JSON.parse(frame.slice('42/realtime,'.length));
        if (
          name === 'domain-event' &&
          supported.has(event?.type) &&
          event.schemaVersion === 1
        ) {
          const captured = { ...event, receivedAt: new Date().toISOString() };
          evidence.domainEvents.push(captured);
          if (event.type === 'application.lifecycle.changed')
            evidence.events.push(captured);
        }
      } catch {
        // Socket.IO also carries non-domain control frames.
      }
    });
    socket.on('close', () => {
      transport.closedAt = new Date().toISOString();
      sockets.delete(socket);
      evidence.connected = sockets.size > 0;
    });
  });
  page.on('response', (r) => {
    if (
      r.request().method() === 'GET' &&
      r.status() === 200 &&
      r.url().includes('/api/v1/') &&
      !r.url().includes('/auth/')
    )
      evidence.refetches.push({
        path: new URL(r.url()).pathname,
        at: new Date().toISOString(),
      });
  });
  return evidence;
}
module.exports = { capture, supported };
