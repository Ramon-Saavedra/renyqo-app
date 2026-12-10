const fs = require('node:fs');
const { expect } = require('@playwright/test');
const api = 'https://cross-stack.test:3444/api/v1';
const front = 'https://cross-stack.test:3443';
const registrations = new WeakMap();
function fixture(scenario) {
  const manifest = JSON.parse(fs.readFileSync('/fixture/actors.json', 'utf8'));
  if (!manifest.scenarios[scenario]) throw new Error('UNKNOWN_SCENARIO');
  return manifest.scenarios[scenario];
}
async function login(browser, account) {
  const context = await browser.newContext({
    baseURL: front,
    locale: 'de-DE',
    timezoneId: 'Europe/Berlin',
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.setDefaultNavigationTimeout(30000);
  const evidence = { events: [], refetches: [], connected: false };
  const sockets = new Set();
  page.on('websocket', (socket) => {
    if (!socket.url().startsWith('wss://cross-stack.test:3444/socket.io/'))
      return;
    socket.on('framereceived', ({ payload }) => {
      const frame = String(payload);
      if (frame.startsWith('40/realtime,')) {
        sockets.add(socket);
        evidence.connected = true;
      }
      if (!frame.startsWith('42/realtime,')) return;
      try {
        const [type, event] = JSON.parse(frame.slice('42/realtime,'.length));
        if (
          type === 'domain-event' &&
          event?.type === 'application.lifecycle.changed'
        )
          evidence.events.push({
            ...event,
            receivedAt: new Date().toISOString(),
          });
      } catch {
        /* Non-domain frames are deliberately not collected. */
      }
    });
    socket.on('close', () => {
      sockets.delete(socket);
      evidence.connected = sockets.size > 0;
    });
  });
  page.on('response', (response) => {
    if (
      response.request().method() === 'GET' &&
      response.status() === 200 &&
      /\/api\/v1\/(applicant\/applications|me\/notifications)/.test(
        response.url(),
      )
    )
      evidence.refetches.push({
        path: new URL(response.url()).pathname,
        at: new Date().toISOString(),
      });
  });
  await page.goto('/login');
  await page.getByLabel(/E-Mail/i).fill(account.email);
  await page.locator('#login-password').fill(account.password);
  await page.getByRole('button', { name: /^Anmelden$/ }).click();
  await expect(page).not.toHaveURL(/\/login/);
  const actor = { context, page, account, evidence };
  registrations.set(context, actor);
  const me = await get(actor, '/auth/me');
  expect(me.id ?? me.user?.id).toBe(account.id);
  checkpoint('session', 'authenticated-browser', { actorId: account.id });
  return actor;
}
async function get(actor, route, status = 200) {
  const response = await actor.context.request.get(api + route, {
    headers: actor.account.workspaceId
      ? { 'x-workspace-id': actor.account.workspaceId }
      : {},
  });
  expect(response.status(), `GET ${route}`).toBe(status);
  return response.json();
}
async function mutate(
  actor,
  route,
  data,
  method = 'patch',
  workspaceId = actor.account.workspaceId,
) {
  const token = (await get(actor, '/auth/csrf-token')).csrfToken;
  return actor.context.request[method](api + route, {
    data,
    headers: {
      Origin: front,
      'x-csrf-token': token,
      ...(workspaceId ? { 'x-workspace-id': workspaceId } : {}),
    },
  });
}
function workspace(actor, route) {
  return `${route}${route.includes('?') ? '&' : '?'}workspaceId=${actor.account.workspaceId}`;
}
function checkpoint(scenario, stage, data) {
  fs.appendFileSync(
    '/evidence/rental-checkpoints.jsonl',
    JSON.stringify({ scenario, stage, ...data, at: new Date().toISOString() }) +
      '\n',
  );
}
function diagnose(contexts, info) {
  const actors = contexts
    .map((context) => registrations.get(context))
    .filter(Boolean);
  fs.mkdirSync('/private/diagnostics', { recursive: true });
  fs.writeFileSync(
    `/private/diagnostics/${info.testId.replace(/[^a-zA-Z0-9-]/g, '_')}.json`,
    JSON.stringify(
      {
        title: info.title,
        actors: actors.map((a) => ({
          actorId: a.account.id,
          evidence: a.evidence,
        })),
      },
      null,
      2,
    ),
  );
}
module.exports = {
  fixture,
  login,
  get,
  mutate,
  workspace,
  checkpoint,
  diagnose,
  api,
  front,
};
