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
  await require('./realtime-admission.cjs').admit();
  const context = await browser.newContext({
    baseURL: front,
    locale: 'de-DE',
    timezoneId: 'Europe/Berlin',
    proxy: require('./client-network.cjs').clientProxy(),
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.setDefaultNavigationTimeout(30000);
  const evidence = require('./realtime-evidence.cjs').capture(
    page,
    account.workspaceId,
  );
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
