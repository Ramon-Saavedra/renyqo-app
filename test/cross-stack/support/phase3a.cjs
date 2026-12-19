const fs = require('node:fs');
const { expect } = require('@playwright/test');
const {
  fixture,
  login,
  get,
  workspace,
  checkpoint,
  diagnose,
} = require('./actors.cjs');
async function setup(browser, name) {
  require('./client-network.cjs').beginClientCohort(name);
  const accounts = fixture(name),
    contexts = [];
  const provider = await login(browser, accounts.provider);
  contexts.push(provider.context);
  const applicant = await login(browser, accounts.a1);
  contexts.push(applicant.context);
  const data = accounts.preconditions;
  if (['withdraw-active', 'viewing-negotiation'].includes(name)) {
    const foreign = await login(browser, accounts.foreign),
      other = await login(browser, accounts.a8);
    contexts.push(foreign.context, other.context);
    for (const suffix of ['workspace', 'viewing-workflow']) {
      await get(
        foreign,
        `/provider/applications/${data.applications[0].id}/${suffix}`,
        404,
      );
      await get(
        other,
        `/applicant/applications/${data.applications[0].id}/${suffix}`,
        404,
      );
    }
    await get(
      provider,
      `/provider/applications/${data.applications[6].id}/workspace`,
      404,
    );
  }
  const j = { name, accounts, provider, applicant, contexts, ...data };
  j.openProvider = async () =>
    provider.page.goto(
      workspace(
        provider,
        `/provider/applications/${data.applications[0].id}?listingId=${data.listing.id}&section=viewing`,
      ),
    );
  j.openApplicant = async (index = 0, actor = applicant) =>
    actor.page.goto(
      `/applicant/applications/${data.applications[index].id}?section=viewing`,
    );
  j.close = async (info) => {
    diagnose(contexts, info);
    await Promise.all(contexts.map((c) => c.close()));
  };
  return j;
}
async function actor(j, browser, index) {
  const a = await login(browser, j.accounts[`a${index + 1}`]);
  j.contexts.push(a.context);
  return a;
}
function response(page, suffix, method = 'PATCH') {
  const p = page.waitForResponse(
    (r) => r.url().endsWith(suffix) && r.request().method() === method,
  );
  p.catch(() => {});
  return p;
}
async function mutation(page, suffix, click, method = 'PATCH', status = 200) {
  const p = response(page, suffix, method);
  await click();
  const r = await p;
  expect(r.status(), suffix).toBe(status);
  return r.json();
}
async function watch(a, applicationId, expectedStatus) {
  await a.page.goto(`/applicant/applications/${applicationId}`);
  await expect.poll(() => a.evidence.connected).toBe(true);
  const index = a.evidence.domainEvents.length,
    at = Date.now();
  const refetch = a.page.waitForResponse(
    async (r) =>
      a.evidence.domainEvents
        .slice(index)
        .some((e) => e.applicationId === applicationId) &&
      r.status() === 200 &&
      r.request().method() === 'GET' &&
      (r.url().endsWith(`/applicant/applications/${applicationId}/workspace`) ||
        (!expectedStatus &&
          r
            .url()
            .endsWith(
              `/applicant/applications/${applicationId}/viewing-workflow`,
            ))) &&
      (!expectedStatus ||
        (await r.json()).application.status === expectedStatus),
    { timeout: 30000 },
  );
  refetch.catch(() => {});
  return { a, applicationId, index, at, refetch };
}
async function delivery(w) {
  await w.refetch;
  await expect
    .poll(() =>
      w.a.evidence.domainEvents
        .slice(w.index)
        .some((e) => e.applicationId === w.applicationId),
    )
    .toBe(true);
  const events = w.a.evidence.domainEvents
    .slice(w.index)
    .filter((e) => e.applicationId === w.applicationId);
  expect(w.a.evidence.refetches.some((r) => Date.parse(r.at) >= w.at)).toBe(
    true,
  );
  return events;
}
async function save(j, changes = {}, extra = {}) {
  const expected = j.applications.map((a) => ({
    id: a.id,
    status: a.status,
    ...(changes[a.id] || {}),
  }));
  const proof = {
    name: j.name,
    listingId: j.listing.id,
    providerId: j.provider.account.id,
    applications: expected,
    promotions: [],
    history: j.history,
    baselinePositions: j.positions,
    baselineQueues: j.applications.map((a) => ({
      id: a.id,
      queueOrder: a.queueOrder,
    })),
    ...extra,
  };
  for (const a of proof.applications) {
    const who = a.id === j.applications[0].id ? j.applicant : null;
    if (who) {
      const actual = await get(
        who,
        `/applicant/applications/${a.id}/workspace`,
      );
      expect(actual.application.status).toBe(a.status);
    }
  }
  const file = '/private/phase3a-proof.json';
  const run = JSON.parse(fs.readFileSync('/fixture/actors.json')).run;
  const manifest = fs.existsSync(file)
    ? JSON.parse(fs.readFileSync(file))
    : { run, scenarios: [] };
  expect(manifest.scenarios.some((s) => s.name === j.name)).toBe(false);
  manifest.scenarios.push(proof);
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2));
  checkpoint(j.name, 'phase3a-browser-proven', { listingId: j.listing.id });
}
module.exports = { setup, actor, response, mutation, watch, delivery, save };
