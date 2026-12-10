const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { expect } = require('@playwright/test');
const { get, login, checkpoint } = require('./actors.cjs');
async function watch(actor, application, selected) {
  await expect(actor.page).toHaveURL(
    new RegExp(`/applicant/applications/${application.id}`),
  );
  await expect.poll(() => actor.evidence.connected).toBe(true);
  await actor.page.getByRole('button', { name: /^Benachrichtigungen/ }).click();
  actor.evidence.events.length = 0;
  actor.evidence.refetches.length = 0;
  const refreshed = actor.page.waitForResponse(
    async (r) => {
      if (
        !r
          .url()
          .endsWith(`/applicant/applications/${application.id}/workspace`) ||
        r.status() !== 200 ||
        r.request().method() !== 'GET'
      )
        return false;
      return (
        (await r.json()).application?.status ===
        (selected ? 'ACCEPTED' : 'REJECTED')
      );
    },
    { timeout: 120000 },
  );
  refreshed.catch(() => {});
  return { response: refreshed };
}
async function notification(actor, applicationId, selected) {
  const list = await get(actor, '/me/notifications?limit=100');
  const items = list.items.filter(
    (n) =>
      n.target.applicationId === applicationId &&
      n.type === (selected ? 'APPLICATION_ACCEPTED' : 'APPLICATION_REJECTED'),
  );
  expect(items).toHaveLength(1);
  return {
    id: items[0].id,
    sourceActivityId: items[0].target.activityId,
    recipientId: actor.account.id,
  };
}
async function assertOnline(actor, application, selected, response) {
  await response;
  await expect
    .poll(() =>
      actor.evidence.events.some((e) => e.applicationId === application.id),
    )
    .toBe(true);
  await expect(
    actor.page.getByRole('heading', {
      name: selected
        ? 'Der Anbieter hat sich für dich entschieden'
        : 'Absage für diese Wohnung',
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    actor.page.getByText(
      selected ? 'Bewerbung angenommen' : 'Bewerbung abgelehnt',
      { exact: true },
    ),
  ).toBeVisible();
  for (const event of actor.evidence.events)
    expect(event.applicationId).toBe(application.id);
  expect(
    actor.evidence.refetches.some(
      (r) =>
        r.path.endsWith('/workspace') &&
        actor.evidence.events.some(
          (e) => Date.parse(r.at) >= Date.parse(e.receivedAt),
        ),
    ),
  ).toBe(true);
  return notification(actor, application.id, selected);
}
async function observeOffline() {
  const requestId = randomUUID();
  fs.writeFileSync(
    '/private/offline-observation-request.json',
    JSON.stringify({ requestId }),
  );
  await expect
    .poll(
      () => {
        const file = '/evidence/observer-offline.json';
        if (!fs.existsSync(file)) return false;
        const report = JSON.parse(fs.readFileSync(file, 'utf8'));
        return report.passed && report.requestId === requestId;
      },
      { timeout: 30000 },
    )
    .toBe(true);
  return JSON.parse(fs.readFileSync('/evidence/observer-offline.json', 'utf8'));
}
async function reconnect(browser, account, application, durable, contexts) {
  const actor = await login(browser, account);
  contexts.push(actor.context);
  await actor.page.goto(`/applicant/applications/${application.id}`);
  await expect(
    actor.page.getByRole('heading', {
      name: 'Absage für diese Wohnung',
      exact: true,
    }),
  ).toBeVisible();
  await actor.page.getByRole('button', { name: /^Benachrichtigungen/ }).click();
  await expect(
    actor.page.getByText('Bewerbung abgelehnt', { exact: true }),
  ).toBeVisible();
  const item = await notification(actor, application.id, false);
  expect(item.id).toBe(durable.id);
  expect(item.sourceActivityId).toBe(durable.source_activity_id);
  expect(Date.parse(durable.created_at)).toBeLessThan(Date.now());
  checkpoint('lifecycle', 'offline-durable-notification-reconnected', {
    applicationId: application.id,
    notificationId: item.id,
  });
  return { actor, item };
}
module.exports = {
  watch,
  assertOnline,
  notification,
  observeOffline,
  reconnect,
};
