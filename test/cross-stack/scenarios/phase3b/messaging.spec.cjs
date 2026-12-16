const { test, expect } = require('@playwright/test');
const { phase3bScenarios } = require('../../suites.cjs');
const { setup, save } = require('../../support/phase3b.cjs');
const {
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
} = require('../../support/messaging-journey.cjs');
const { get, mutate } = require('../../support/actors.cjs');
const { withdraw } = require('../../support/application-transitions.cjs');

for (const name of phase3bScenarios) {
  test(`phase3b: ${name}`, async ({ browser }) => {
    test.setTimeout(180000);
    const j = await setup(browser, name);
    try {
      const appId = j.application.id;
      const listingId = j.listing.id;
      const extra = { events: [] };

      if (name === 'team-messaging-thread') {
        await sendApplicantMessage(j.applicant, appId, 'Frage der Bewerberin');
        await openProviderMessages(j.provider, listingId, appId);
        await sendProviderMessage(j.provider, appId, 'Antwort der Verwaltung');
        await openProviderMessages(j.agent, listingId, appId);
        const sent = await sendProviderMessage(
          j.agent,
          appId,
          'Antwort der Agentin',
        );
        await expect(
          j.agent.page.getByRole('log', { name: 'Nachrichtenverlauf' }),
        ).toContainText('Antwort der Agentin');
        expect(sent.sender?.snapshot?.displayName || sent.sender).toBeTruthy();
        extra.messages = 3;
      } else if (name === 'personal-review-dual-member') {
        await sendApplicantMessage(j.applicant, appId, 'Eins');
        await sendApplicantMessage(j.applicant, appId, 'Zwei');
        await sendApplicantMessage(j.applicant, appId, 'Drei');
        const ownerSummary = await providerSummary(j.provider, appId);
        expect(ownerSummary.unreadCount).toBe(3);
        await mutate(
          j.provider,
          `/provider/applications/${appId}/conversation/read`,
          { throughSequence: 3 },
          'patch',
        );
        const afterOwner = await providerSummary(j.provider, appId);
        expect(afterOwner.pendingPersonalReviewCount).toBe(0);
        const agentSummary = await providerSummary(j.agent, appId);
        expect(agentSummary.unreadCount).toBe(0);
        expect(agentSummary.pendingPersonalReviewCount).toBe(3);
        extra.personalPending = 3;
      } else if (name === 'realtime-fanout-online') {
        await openProviderMessages(j.provider, listingId, appId);
        await openProviderMessages(j.agent, listingId, appId);
        const ownerWatch = await watchConversation(j.provider, appId);
        const agentWatch = await watchConversation(j.agent, appId);
        await sendApplicantMessage(j.applicant, appId, 'Realtime Probe');
        const ownerEvents = await awaitConversationDelivery(ownerWatch);
        const agentEvents = await awaitConversationDelivery(agentWatch);
        expect(
          ownerEvents.some((e) => e.type === 'conversation.message.created'),
        ).toBe(true);
        expect(
          agentEvents.some((e) => e.type === 'conversation.message.created'),
        ).toBe(true);
        extra.events = [...ownerEvents, ...agentEvents];
      } else if (name === 'messaging-tenant-isolation') {
        await get(j.agent, `/provider/applications/${appId}/conversation`, 404);
        await get(
          j.foreign,
          `/provider/applications/${appId}/conversation`,
          404,
        );
        extra.agentDenied = true;
      } else if (name === 'membership-revocation') {
        await sendApplicantMessage(j.applicant, appId, 'Vor Suspendierung');
        await get(j.agent, `/provider/applications/${appId}/conversation`, 404);
        const ownerSummary = await providerSummary(j.provider, appId);
        expect(ownerSummary.unreadCount).toBe(1);
        extra.agentSuspended = true;
      } else if (name === 'applicant-privacy') {
        await sendProviderMessage(j.provider, appId, 'Intern sichtbar');
        const detail = await get(
          j.applicant,
          `/applicant/applications/${appId}/conversation`,
        );
        const payload = JSON.stringify(detail);
        expect(payload).not.toMatch(
          /membershipId|displayColor|senderSnapshot|actorDisplayNameAtTime|actorColorAtTime|colorId|workspaceId/i,
        );
        expect(detail.messages[0].senderType).toBe('PROVIDER');
        extra.privacy = true;
      } else if (name === 'lifecycle-conversation-sync') {
        await sendApplicantMessage(j.applicant, appId, 'Vor Rückzug');
        await j.applicant.page.goto(
          `/applicant/applications/${appId}?section=messages`,
        );
        await withdraw(j.applicant, appId);
        const blocked = await mutate(
          j.provider,
          `/provider/applications/${appId}/conversation/messages`,
          { body: 'Nach Rückzug' },
          'post',
        );
        expect(blocked.status()).toBe(409);
        extra.withdrawn = true;
      } else if (name === 'listing-reassignment-recipient') {
        await sendApplicantMessage(j.applicant, appId, 'Zuweisung Probe');
        await providerSummary(j.agent, appId);
        await reassignListing(
          j.provider,
          listingId,
          j.provider.account.membershipId,
        );
        await get(j.agent, `/provider/applications/${appId}/conversation`, 404);
        const ownerSummary = await providerSummary(j.provider, appId);
        expect(ownerSummary.unreadCount).toBe(1);
        extra.reassigned = true;
      } else if (name === 'multi-session-devices') {
        const peer = await secondSession(browser, j.agent.account);
        j.contexts.push(peer.context);
        await openProviderMessages(j.agent, listingId, appId);
        await openProviderMessages(peer, listingId, appId);
        const watchA = await watchConversation(j.agent, appId);
        const watchB = await watchConversation(peer, appId);
        await sendApplicantMessage(j.applicant, appId, 'Zwei Geräte');
        const eventsA = await awaitConversationDelivery(watchA);
        const eventsB = await awaitConversationDelivery(watchB);
        expect(
          eventsA.some((e) => e.type === 'conversation.message.created'),
        ).toBe(true);
        expect(
          eventsB.some((e) => e.type === 'conversation.message.created'),
        ).toBe(true);
        extra.sessions = 2;
        extra.events = [...eventsA, ...eventsB];
      } else if (name === 'reconnect-http-resync') {
        await openProviderMessages(j.provider, listingId, appId);
        const before = await providerSummary(j.provider, appId);
        const refetchAt = j.provider.evidence.refetches.length;
        await sendApplicantMessage(j.applicant, appId, 'Resync Probe');
        await j.provider.page.reload({ waitUntil: 'domcontentloaded' });
        await expect(
          j.provider.page.getByRole('region', { name: 'Nachrichten' }),
        ).toBeVisible({ timeout: 30000 });
        await expect.poll(() => j.provider.evidence.connected).toBe(true);
        const after = await providerSummary(j.provider, appId);
        expect(after.unreadCount).toBeGreaterThan(before.unreadCount ?? 0);
        expect(
          j.provider.evidence.refetches
            .slice(refetchAt)
            .some((r) => r.path.includes('/conversation')),
        ).toBe(true);
        extra.resynced = true;
      } else if (name === 'lifecycle-viewing-invalidation') {
        await sendApplicantMessage(j.applicant, appId, 'Vor Ablehnung');
        await openProviderMessages(j.provider, listingId, appId);
        const watch = await watchDomainInvalidation(j.provider, appId);
        const reject = await mutate(
          j.provider,
          `/provider/applications/${appId}/reject`,
          {},
          'patch',
        );
        expect(reject.status()).toBe(200);
        const events = await awaitDomainTypes(watch, [
          'application.lifecycle.changed',
          'application.viewing.changed',
        ]);
        extra.invalidationTypes = [...new Set(events.map((e) => e.type))];
        extra.events = events;
      }

      await save(j, extra);
    } finally {
      await j.close({ title: `phase3b: ${name}`, testId: name });
    }
  });
}
