const { test, expect } = require('@playwright/test');
const { readFileSync, appendFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const front = 'https://cross-stack.test:3443';
const api = 'https://cross-stack.test:3444';
const mark = (stage) =>
  appendFileSync(
    '/evidence/browser-checkpoints.jsonl',
    JSON.stringify({ stage, at: new Date().toISOString() }) + '\n',
  );
test('phase1: trusted browser authentication, CSRF and actual WebSocket', async ({
  browser,
}) => {
  require('../support/client-network.cjs').beginClientCohort('infrastructure');
  const account = JSON.parse(readFileSync('/fixture/account.json', 'utf8'));
  const context = await browser.newContext({
    proxy: require('../support/client-network.cjs').clientProxy(),
  });
  const page = await context.newPage();
  try {
    await expect
      .poll(
        async () => {
          try {
            return (await context.request.get(`${api}/api/v1/ready`)).status();
          } catch {
            return 0;
          }
        },
        { timeout: 30000 },
      )
      .toBe(200);
    mark('trusted-api-ready');
    execFileSync(
      process.execPath,
      [
        '-e',
        `fetch('${api}/api/v1/ready').then(()=>process.exit(1)).catch(e=>process.exit(['SELF_SIGNED_CERT_IN_CHAIN','UNABLE_TO_VERIFY_LEAF_SIGNATURE','UNABLE_TO_GET_ISSUER_CERT_LOCALLY'].includes(e.cause?.code)?0:2))`,
      ],
      { env: { ...process.env, NODE_EXTRA_CA_CERTS: '' } },
    );
    mark('untrusted-ca-rejected');
    const socketConnected = new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('REAL_WEBSOCKET_CONNECT_TIMEOUT')),
        20000,
      );
      page.on('websocket', (socket) => {
        if (!socket.url().startsWith('wss://cross-stack.test:3444/socket.io/'))
          return;
        socket.on('framereceived', ({ payload }) => {
          if (String(payload).startsWith('40/realtime,')) {
            clearTimeout(timer);
            resolve();
          }
        });
      });
    });
    // Keep timeout rejection handled even if an earlier assertion fails.
    socketConnected.catch(() => {});
    await page.goto('/login');
    mark('trusted-browser-login-page');
    await page.locator('#login-email').fill(account.email);
    await page.locator('#login-password').fill(account.password);
    await page.getByRole('button', { name: /Anmelden/i }).click();
    await expect(page).not.toHaveURL(/\/login/);
    mark('browser-login-complete');
    await page.goto('/applicant/applications');
    await expect(
      page.getByRole('heading', { name: 'Meine Bewerbungen' }),
    ).toBeVisible();
    await socketConnected;
    mark('protected-route-and-websocket-connected');
    const sid = (await context.cookies(api)).find(
      (cookie) => cookie.name === 'sid',
    );
    expect(Boolean(sid?.secure && sid.httpOnly && sid.sameSite === 'Lax')).toBe(
      true,
    );
    const me = await context.request.get(`${api}/api/v1/auth/me`);
    expect(me.status()).toBe(200);
    // Invalid CSRF must not log the authenticated user out.
    const missing = await context.request.post(`${api}/api/v1/auth/logout`, {
      headers: { Origin: front },
    });
    expect(missing.status()).toBe(403);
    expect((await missing.json()).code).toBe('CSRF_TOKEN_INVALID');
    const token = (
      await (await context.request.get(`${api}/api/v1/auth/csrf-token`)).json()
    ).csrfToken;
    const foreign = await context.request.post(`${api}/api/v1/auth/logout`, {
      headers: { Origin: 'https://foreign.invalid', 'x-csrf-token': token },
    });
    expect(foreign.status()).toBe(403);
    expect((await foreign.json()).code).toBe('CSRF_ORIGIN_INVALID');
    mark('secure-cookie-and-csrf-enforced');
    expect((await context.request.get(`${api}/api/v1/auth/me`)).status()).toBe(
      200,
    );
    const logout = await context.request.post(`${api}/api/v1/auth/logout`, {
      headers: { Origin: front, 'x-csrf-token': token },
    });
    expect(logout.status()).toBe(200);
    expect((await context.request.get(`${api}/api/v1/auth/me`)).status()).toBe(
      401,
    );
    await require('../support/client-isolation.cjs').assertClientIsolation(
      browser,
      context,
      api,
      front,
    );
    mark('real-client-ip-isolation-and-production-login-quota-enforced');
  } finally {
    await context.close();
  }
});
