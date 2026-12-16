const { randomUUID } = require('node:crypto');
const { expect } = require('@playwright/test');
const { workspace, mutate, get, login } = require('./actors.cjs');

async function openProviderMessages(provider, listingId, applicationId) {
  await provider.page.goto(
    workspace(
      provider,
      `/provider/applications/${applicationId}?listingId=${listingId}&section=messages`,
    ),
  );
  await expect(
    provider.page.getByRole('region', { name: 'Nachrichten' }),
  ).toBeVisible({ timeout: 30000 });
}

async function sendApplicantMessage(actor, applicationId, body) {
  const response = await mutate(
    actor,
    `/applicant/applications/${applicationId}/conversation/messages`,
    { body },
    'post',
    null,
  );
  expect(response.status()).toBe(201);
  return response.json();
}

async function sendProviderMessage(actor, applicationId, body) {
  const response = await mutate(
    actor,
    `/provider/applications/${applicationId}/conversation/messages`,
    { body },
    'post',
  );
  expect(response.status()).toBe(201);
  return response.json();
}

async function providerSummary(actor, applicationId) {
  return get(actor, `/provider/applications/${applicationId}/conversation`);
}

async function watchConversation(actor, applicationId) {
  await expect.poll(() => actor.evidence.connected).toBe(true);
  const index = actor.evidence.domainEvents.length;
  const at = Date.now();
  const refetch = actor.page.waitForResponse(
    (r) =>
      actor.evidence.domainEvents
        .slice(index)
        .some(
          (e) =>
            e.applicationId === applicationId &&
            String(e.type).startsWith('conversation.'),
        ) &&
      r.status() === 200 &&
      r.request().method() === 'GET' &&
      r.url().includes(applicationId) &&
      r.url().includes('/conversation'),
    { timeout: 45000 },
  );
  refetch.catch(() => {});
  return { actor, applicationId, index, at, refetch };
}

async function awaitConversationDelivery(watch) {
  await watch.refetch;
  await expect
    .poll(() =>
      watch.actor.evidence.domainEvents
        .slice(watch.index)
        .some(
          (e) =>
            e.applicationId === watch.applicationId &&
            String(e.type || '').startsWith('conversation.'),
        ),
    )
    .toBe(true);
  return watch.actor.evidence.domainEvents
    .slice(watch.index)
    .filter((e) => e.applicationId === watch.applicationId);
}

async function reassignListing(actor, listingId, targetMembershipId) {
  const listing = await get(actor, `/provider/listings/${listingId}`);
  const response = await mutate(
    actor,
    `/provider/listings/${listingId}/responsibility`,
    {
      targetMembershipId,
      expectedListingRevision: listing.revision,
      commandId: randomUUID(),
    },
    'patch',
  );
  expect(response.status()).toBe(200);
  return response.json();
}

async function watchDomainInvalidation(actor, applicationId) {
  await expect.poll(() => actor.evidence.connected).toBe(true);
  const index = actor.evidence.domainEvents.length;
  const at = Date.now();
  const refetch = actor.page.waitForResponse(
    (r) =>
      actor.evidence.domainEvents
        .slice(index)
        .some((e) => e.applicationId === applicationId) &&
      r.status() === 200 &&
      r.request().method() === 'GET' &&
      r.url().includes(applicationId),
    { timeout: 45000 },
  );
  refetch.catch(() => {});
  return { actor, applicationId, index, at, refetch };
}

async function awaitDomainTypes(watch, types) {
  await expect
    .poll(
      () => {
        const events = watch.actor.evidence.domainEvents
          .slice(watch.index)
          .filter((e) => e.applicationId === watch.applicationId);
        return types.every((type) => events.some((e) => e.type === type));
      },
      { timeout: 45000 },
    )
    .toBe(true);
  await watch.refetch;
  expect(
    watch.actor.evidence.refetches.some(
      (r) =>
        Date.parse(r.at) >= watch.at && r.path.includes(watch.applicationId),
    ),
  ).toBe(true);
  return watch.actor.evidence.domainEvents
    .slice(watch.index)
    .filter((e) => e.applicationId === watch.applicationId);
}

async function secondSession(browser, account) {
  return login(browser, account);
}

module.exports = {
  openProviderMessages,
  sendApplicantMessage,
  sendProviderMessage,
  providerSummary,
  watchConversation,
  awaitConversationDelivery,
  reassignListing,
  watchDomainInvalidation,
  awaitDomainTypes,
  secondSession,
};
