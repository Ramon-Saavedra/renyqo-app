// Real TLS/Chromium connections against the isolated deployed gateway.
const fs = require('node:fs');
const https = require('node:https');
const { chromium } = require('@playwright/test');
async function run() {
  fs.renameSync(
    '/private/shutdown-probe-request.json',
    `/private/shutdown-probe-request-${Date.now()}.used.json`,
  );
  const browser = await chromium.launch();
  const context = await browser.newContext();
  const page = await context.newPage();
  const agent = new https.Agent({
    keepAlive: true,
    ca: fs.readFileSync('/certs/ca.crt'),
  });
  let held;
  const began = Date.now();
  try {
    const account = JSON.parse(fs.readFileSync('/fixture/account.json'));
    await page.goto('https://cross-stack.test:3443/login');
    await page.locator('#login-email').fill(account.email);
    await page.locator('#login-password').fill(account.password);
    await page.getByRole('button', { name: /Anmelden/i }).click();
    await page.waitForURL((url) => !url.pathname.includes('/login'));
    await page.evaluate(
      () =>
        new Promise((resolve, reject) => {
          const socket = new WebSocket(
            'wss://cross-stack.test:3444/socket.io/?EIO=4&transport=websocket',
          );
          globalThis.shutdownSocket = socket;
          socket.onmessage = (event) => {
            if (event.data.startsWith('0')) socket.send('40/realtime,');
            if (event.data.startsWith('40/realtime,')) resolve();
            if (event.data === '2') socket.send('3');
          };
          socket.onerror = () => reject(new Error('WS_CONNECT_FAILED'));
          globalThis.shutdownSocketClosed = new Promise((done) => {
            socket.onclose = (event) =>
              done({ code: event.code, clean: event.wasClean });
          });
        }),
    );
    await new Promise((resolve, reject) => {
      const req = https.get(
        'https://cross-stack.test:3444/api/v1/ready',
        { agent },
        (res) => {
          res.resume();
          res.once('end', resolve);
        },
      );
      req.on('error', reject);
    });
    const idle = Object.values(agent.freeSockets)[0][0];
    const idleClosed = new Promise((resolve) =>
      idle.once('close', () => resolve(true)),
    );
    const token = (
      await (
        await context.request.get(
          'https://cross-stack.test:3444/api/v1/auth/csrf-token',
        )
      ).json()
    ).csrfToken;
    const cookie = (await context.cookies('https://cross-stack.test:3444'))
      .map((item) => `${item.name}=${item.value}`)
      .join('; ');
    let incompleteHttpStatus = null;
    const heldAborted = new Promise((resolve) => {
      held = https.request('https://cross-stack.test:3444/api/v1/auth/login', {
        method: 'POST',
        ca: fs.readFileSync('/certs/ca.crt'),
        headers: {
          Origin: 'https://cross-stack.test:3443',
          'Content-Type': 'application/json',
          'Content-Length': '10000',
          'x-csrf-token': token,
          Cookie: cookie,
        },
      });
      held.on('error', () => resolve(true));
      held.on('response', (res) => {
        incompleteHttpStatus = res.statusCode;
        res.resume();
        resolve(false);
      });
      held.write('{"', () =>
        fs.writeFileSync(
          '/evidence/gateway-live-ready.json',
          JSON.stringify({ ready: true }),
        ),
      );
    });
    const timeout = setTimeout(() => {
      held.destroy();
    }, 20000);
    try {
      const ws = await page.evaluate(() => globalThis.shutdownSocketClosed);
      const result = {
        websocket: ws,
        idleClosed: await idleClosed,
        incompleteHttpAborted: await heldAborted,
        incompleteHttpStatus,
        elapsedMs: Date.now() - began,
      };
      result.passed =
        ws.code === 1001 &&
        ws.clean &&
        result.idleClosed &&
        result.incompleteHttpAborted;
      fs.writeFileSync(
        '/evidence/gateway-live-client.json',
        JSON.stringify(result, null, 2),
      );
      process.exitCode = result.passed ? 0 : 1;
    } finally {
      clearTimeout(timeout);
    }
  } finally {
    held?.destroy();
    agent.destroy();
    await context.close();
    await browser.close();
  }
}
module.exports = { run };
