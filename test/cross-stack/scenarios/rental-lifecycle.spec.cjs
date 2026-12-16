const { test, expect } = require('@playwright/test');
const {
  login,
  get,
  mutate,
  checkpoint,
  diagnose,
} = require('../support/actors.cjs');
const { createJourney } = require('../support/journey.cjs');
const { rent, assertPrivacy } = require('../support/application-journey.cjs');
const { representativeViewings } = require('../support/viewing-journey.cjs');
const {
  watch,
  assertOnline,
  observeOffline,
  reconnect,
} = require('../support/notifications.cjs');
const { terminal, history, saveProof } = require('../support/rental-proof.cjs');
const {
  assertProviderLifecycleEvents,
} = require('../support/realtime-evidence.cjs');
test('phase2: rental lifecycle, privacy, viewings and online/offline delivery', async ({
  browser,
}) => {
  test.setTimeout(300000);
  const contexts = [];
  try {
    const j = await createJourney(browser, 'lifecycle', contexts);
    const { provider, listing, accounts, applications, applicants } = j;
    const viewing = await representativeViewings(j);
    await assertPrivacy(provider, listing, accounts, applications);
    const historyBaseline = (
      await Promise.all(
        applications.map((a, i) => history(applicants[i], a.id)),
      )
    )
      .flat()
      .map((a) => ({ id: a.id, type: a.type, occurredAt: a.occurredAt }));
    const historyIds = historyBaseline.map((a) => a.id);
    const online = [0, 2, 3, 5],
      offline = [1, 4, 6];
    const refetches = new Map();
    for (const i of online)
      refetches.set(i, await watch(applicants[i], applications[i], i === 2));
    for (const i of offline) await applicants[i].context.close();
    const waitedAt = Date.now();
    await expect
      .poll(() => Date.now() >= viewing.startsAt, {
        timeout: 90000,
        intervals: [100, 250],
      })
      .toBe(true);
    checkpoint(j.name, 'appointment-start-boundary-observed', {
      startsAt: new Date(viewing.startsAt).toISOString(),
      boundaryWaitMs: Date.now() - waitedAt,
    });
    const providerEventIndex = provider.evidence.events.length;
    await rent(provider, listing, applications[2]);
    const activeIds = applications
      .filter((a) => a.status === 'ACTIVE')
      .map((a) => a.id);
    await expect
      .poll(() =>
        [
          ...new Set(
            provider.evidence.events
              .slice(providerEventIndex)
              .map((e) => e.applicationId),
          ),
        ].sort(),
      )
      .toEqual([...activeIds].sort());
    const providerEvents = assertProviderLifecycleEvents(
      provider.evidence.events.slice(providerEventIndex),
      { ...provider.account, listingId: listing.id },
      activeIds,
    );
    const notifications = [],
      events = [];
    for (const i of online) {
      notifications.push(
        await assertOnline(
          applicants[i],
          applications[i],
          i === 2,
          refetches.get(i).response,
        ),
      );
      events.push(...applicants[i].evidence.events);
    }
    const common = {
      name: j.name,
      listingId: listing.id,
      providerId: provider.account.id,
      providerMembershipId: provider.account.membershipId,
      providerEvents,
      selectedId: applications[2].id,
      applications: applications.map((a, i) => ({
        id: a.id,
        applicantId: applicants[i].account.id,
        initialStatus: a.status,
      })),
      historyIds,
      historyBaseline,
      viewings: viewing.expected,
      viewingCases: viewing.cases,
      notifications,
      events,
    };
    saveProof({ ...common, phase: 'offline' });
    const observed = await observeOffline();
    const durable = observed.observations.find(
      (s) => s.scenario === j.name,
    ).notifications;
    for (const i of offline) {
      const item = durable.find(
        (n) =>
          n.recipient_id === applicants[i].account.id &&
          n.type === 'APPLICATION_REJECTED',
      );
      expect(item).toBeTruthy();
      const reconnected = await reconnect(
        browser,
        applicants[i].account,
        applications[i],
        item,
        contexts,
      );
      notifications.push(reconnected.item);
      applicants[i] = reconnected.actor;
    }
    await terminal(j, applications[2].id, {
      providerMembershipId: provider.account.membershipId,
      providerEvents,
      historyIds,
      historyBaseline,
      viewings: viewing.expected,
      viewingCases: viewing.cases,
      notifications,
      events,
    });
    const late = await login(browser, accounts.a8);
    contexts.push(late.context);
    await late.page.goto('/listings');
    await expect(
      late.page.getByRole('link', { name: listing.title, exact: true }),
    ).toHaveCount(0);
    await get(late, `/listings/${listing.id}`, 404);
    expect(
      (
        await mutate(late, `/listings/${listing.id}/apply`, {}, 'post')
      ).status(),
    ).toBe(404);
    assertProviderLifecycleEvents(
      provider.evidence.events.slice(providerEventIndex),
      { ...provider.account, listingId: listing.id },
      activeIds,
    );
    checkpoint(j.name, 'rental-lifecycle-browser-complete', {
      listingId: listing.id,
      selectedId: applications[2].id,
      online,
      offline,
    });
  } finally {
    diagnose(contexts, test.info());
    await Promise.all(contexts.map((c) => c.close()));
  }
});
