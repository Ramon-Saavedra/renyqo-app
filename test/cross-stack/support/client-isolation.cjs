const { expect } = require('@playwright/test');
const { clientServiceName } = require('./client-network.cjs');
async function assertClientIsolation(browser, context, api, front) {
  const csrf = async (c) =>
    (await (await c.request.get(`${api}/api/v1/auth/csrf-token`)).json())
      .csrfToken;
  const attempt = (c, token, index) =>
    c.request.post(`${api}/api/v1/auth/login`, {
      headers: { Origin: front, 'x-csrf-token': token },
      data: {
        email: `network-isolation-${index}@cross-stack.invalid`,
        password: 'InvalidSyntheticPassword123!',
      },
    });
  const token = await csrf(context);
  // The scenario already made one successful login from this real client IP.
  for (let i = 0; i < 29; i++)
    expect((await attempt(context, token, i)).status()).toBe(401);
  const blocked = await attempt(context, token, 29);
  expect(blocked.status()).toBe(429);
  expect((await blocked.json()).code).toBe('AUTH_RATE_LIMITED');
  expect(Number(blocked.headers()['retry-after'])).toBeGreaterThan(0);
  const independent = await browser.newContext({
    proxy: { server: `http://${clientServiceName('isolation-control')}:3128` },
  });
  try {
    expect(
      (await attempt(independent, await csrf(independent), 0)).status(),
    ).toBe(401);
  } finally {
    await independent.close();
  }
}
module.exports = { assertClientIsolation };
