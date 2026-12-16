const { expect } = require('@playwright/test');
const { get, workspace, checkpoint } = require('./actors.cjs');
function localFields(instant) {
  const parts = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(instant));
  const read = (type) => parts.find((p) => p.type === type).value;
  return {
    date: `${read('year')}-${read('month')}-${read('day')}`,
    time: `${read('hour')}:${read('minute')}`,
  };
}
// Daytime anchor keeps every same-day form (including three counterproposals)
// clear of midnight in Europe/Berlin, independently of the execution hour.
function futureSlot(days = 3) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  date.setUTCHours(9, 0, 0, 0);
  return date.getTime();
}
async function propose(provider, application, startsAt, shortNotice = false) {
  const page = provider.page;
  await page.goto(
    workspace(
      provider,
      `/provider/applications/${application.id}?listingId=${application.listingId}&section=viewing`,
    ),
  );
  const start = localFields(startsAt),
    end = localFields(startsAt + 30 * 60000);
  await page.getByLabel('Datum', { exact: true }).fill(start.date);
  await page.getByLabel('Beginn', { exact: true }).fill(start.time);
  await page.getByLabel('Ende', { exact: true }).fill(end.time);
  if (shortNotice) {
    const warning = page.waitForResponse(
      (r) =>
        r.url().endsWith('/viewing-workflow/invitations') &&
        r.request().method() === 'POST',
    );
    await page
      .getByRole('button', { name: 'Vorschlag senden', exact: true })
      .click();
    expect((await warning).status()).toBe(400);
  }
  const sent = page.waitForResponse(
    (r) =>
      r.url().endsWith('/viewing-workflow/invitations') &&
      r.request().method() === 'POST',
  );
  await page
    .getByRole('button', {
      name: shortNotice ? 'Trotzdem vorschlagen' : 'Vorschlag senden',
      exact: true,
    })
    .click();
  expect((await sent).status()).toBe(200);
  const snapshot = await get(
    provider,
    `/provider/applications/${application.id}/viewing-workflow`,
  );
  expect(snapshot.pendingProposal).not.toBeNull();
  return snapshot.pendingProposal;
}
async function accept(actor, application, proposal) {
  await actor.page.goto(
    `/applicant/applications/${application.id}?section=viewing`,
  );
  const response = actor.page.waitForResponse(
    (r) =>
      r.url().endsWith(`/proposals/${proposal.proposalId}/accept`) &&
      r.request().method() === 'POST',
  );
  await actor.page
    .getByRole('button', { name: 'Termin annehmen', exact: true })
    .click();
  expect((await response).status()).toBe(200);
  const snapshot = await get(
    actor,
    `/applicant/applications/${application.id}/viewing-workflow`,
  );
  expect(snapshot.confirmedAppointment).not.toBeNull();
  return snapshot.confirmedAppointment;
}
async function representativeViewings(j) {
  const future = Math.ceil((Date.now() + 2 * 86400000) / 60000) * 60000;
  const proposal = await propose(j.provider, j.applications[2], future);
  const confirmed = await accept(j.applicants[2], j.applications[2], proposal);
  const pending = await propose(
    j.provider,
    j.applications[1],
    future + 3600000,
  );
  // Real temporal boundary, minute precision required by the product form.
  // Schedule last, then overlap privacy/realtime checks with the short lead time.
  const startsAt = Math.ceil((Date.now() + 20000) / 60000) * 60000;
  const near = await propose(j.provider, j.applications[0], startsAt, true);
  const started = await accept(j.applicants[0], j.applications[0], near);
  checkpoint(j.name, 'real-ui-viewing-preconditions', {
    futureId: confirmed.appointmentId,
    pendingId: pending.proposalId,
    startedId: started.appointmentId,
    startsAt: near.startsAt,
  });
  return {
    startsAt: Date.parse(near.startsAt),
    cases: {
      future: confirmed.appointmentId,
      pending: pending.proposalId,
      started: started.appointmentId,
    },
    expected: [
      { id: confirmed.appointmentId, status: 'CANCELLED' },
      { id: started.appointmentId, status: 'OUTCOME_PENDING' },
    ],
  };
}
module.exports = {
  representativeViewings,
  localFields,
  futureSlot,
  propose,
  accept,
};
