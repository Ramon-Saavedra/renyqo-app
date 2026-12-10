const { runGateway } = require('../../../infra/cross-stack/gateway.cjs');
const gateway = runGateway({
  tls: null,
  targets: [
    {
      port: Number(process.env.GATEWAY_TEST_PORT || 0),
      host: '127.0.0.1',
      targetPort: Number(process.env.GATEWAY_TEST_UPSTREAM),
      websocket: true,
    },
  ],
  drainMs: 1000,
  deadlineMs: 3000,
  emit: (event) => process.send?.(event),
});
gateway.ready.then(
  (ports) => process.send?.({ signal: 'TEST_READY', port: ports[0] }),
  () => {},
);
