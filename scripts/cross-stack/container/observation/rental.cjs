const assert = require('node:assert/strict');
const { assertRentalEvent } = require('../rental-event-evidence.cjs');
const {
  assertNotificationContext,
  membershipsSql,
} = require('./notification-context.cjs');
async function observeRental(client, proof, nonce, report) {
  if (nonce === 'final')
    assert.deepEqual(proof.scenarios.map((s) => s.name).sort(), [
      'authorization',
      'different-candidates',
      'lifecycle',
      'same-candidate',
    ]);
  for (const scenario of proof.scenarios) {
    if (nonce === 'final') assert.equal(scenario.phase, 'complete');
    assert.match(scenario.listingId, /^[a-f0-9-]{36}$/);
    const listing = (
      await client.query(
        'SELECT id,status,rented_at,workspace_id FROM listings WHERE id=$1::uuid',
        [scenario.listingId],
      )
    ).rows[0];
    assert.equal(listing.status, 'rented');
    assert.ok(listing.rented_at);
    const apps = (
      await client.query(
        'SELECT id,applicant_id,status,public_reason,active_at FROM applications WHERE listing_id=$1::uuid ORDER BY id',
        [listing.id],
      )
    ).rows;
    assert.equal(apps.length, scenario.applications.length);
    assert.equal(apps.filter((a) => a.status === 'accepted').length, 1);
    assert.equal(
      apps.find((a) => a.status === 'accepted').id,
      scenario.selectedId,
    );
    for (const app of apps) {
      const expected = scenario.applications.find((a) => a.id === app.id);
      assert.ok(expected);
      assert.equal(app.applicant_id, expected.applicantId);
      if (app.id !== scenario.selectedId) {
        assert.equal(app.status, 'rejected');
        assert.equal(app.public_reason, 'listing_rented');
      }
      if (expected.initialStatus === 'WAITING')
        assert.equal(app.active_at, null);
    }
    const activities = (
      await client.query(
        'SELECT aa.id,aa.application_id,upper(aa.type::text) type,upper(aa.visibility::text) visibility,aa.payload,aa.occurred_at,aa.xmin::text transaction_id FROM application_activities aa JOIN applications a ON a.id=aa.application_id WHERE a.listing_id=$1::uuid',
        [listing.id],
      )
    ).rows;
    for (const id of scenario.historyIds || [])
      assert.ok(
        activities.some((a) => a.id === id),
        'history must be retained',
      );
    for (const baseline of scenario.historyBaseline || []) {
      const actual = activities.find((a) => a.id === baseline.id);
      assert.ok(actual);
      assert.equal(actual.type, baseline.type);
      assert.equal(
        new Date(actual.occurred_at).toISOString(),
        baseline.occurredAt,
      );
    }
    const terminal = activities.filter((a) =>
      ['APPLICATION_ACCEPTED', 'APPLICATION_REJECTED'].includes(a.type),
    );
    assert.equal(terminal.length, apps.length);
    assert.equal(
      activities.filter((a) => a.type === 'APPLICATION_PROMOTED_TO_ACTIVE')
        .length,
      0,
    );
    const notifications = (
      await client.query(
        'SELECT id,application_id,recipient_id,upper(recipient_side::text) recipient_side,workspace_id,recipient_membership_id,source_activity_id,upper(type::text) type,created_at FROM notifications WHERE listing_id=$1::uuid',
        [listing.id],
      )
    ).rows;
    const memberships = (await client.query(membershipsSql, [listing.id])).rows;
    assertNotificationContext({
      applications: apps,
      notifications,
      memberships,
    });
    for (const activity of terminal) {
      const app = apps.find((a) => a.id === activity.application_id);
      const matching = notifications.filter(
        (n) => n.source_activity_id === activity.id,
      );
      assert.equal(matching.length, 1);
      assert.equal(matching[0].recipient_id, app.applicant_id);
      const initial = scenario.applications.find((a) => a.id === app.id);
      assert.equal(
        activity.visibility,
        initial.initialStatus === 'WAITING' ? 'APPLICANT' : 'BOTH',
      );
    }
    for (const expected of scenario.notifications || []) {
      const actual = notifications.find((n) => n.id === expected.id);
      assert.ok(actual);
      assert.equal(actual.recipient_id, expected.recipientId);
      assert.equal(actual.source_activity_id, expected.sourceActivityId);
    }
    const outbox = (
      await client.query(
        'SELECT o.id,o.type,o.application_id,o.payload,o.dispatched_at,o.deduplication_key FROM outbox_events o JOIN applications a ON a.id=o.application_id WHERE a.listing_id=$1::uuid',
        [listing.id],
      )
    ).rows;
    for (const event of scenario.events || []) {
      const stored = outbox.find((o) => o.id === event.eventId);
      assertRentalEvent(
        event,
        stored,
        terminal.find((a) => a.application_id === event.applicationId),
      );
    }
    if (scenario.name === 'lifecycle' && nonce === 'final') {
      const expectedIds = scenario.applications
        .filter((a) => a.initialStatus === 'ACTIVE')
        .map((a) => a.id)
        .sort();
      assert.deepEqual(
        [
          ...new Set(
            (scenario.providerEvents || []).map((e) => e.applicationId),
          ),
        ].sort(),
        expectedIds,
      );
      const member = memberships.find(
        (m) => m.id === scenario.providerMembershipId,
      );
      assert.ok(member);
      assert.equal(member.user_id, scenario.providerId);
      for (const event of scenario.providerEvents) {
        assert.equal(event.workspaceId, listing.workspace_id);
        assert.equal(event.membershipId, member.id);
        assertRentalEvent(
          event,
          outbox.find((o) => o.id === event.eventId),
          terminal.find((a) => a.application_id === event.applicationId),
        );
      }
    }
    assert.equal(
      notifications.filter(
        (n) =>
          terminal.some((a) => a.id === n.source_activity_id) &&
          n.recipient_id === scenario.providerId,
      ).length,
      0,
    );
    const workflows = (
      await client.query(
        'SELECT w.application_id,upper(w.state::text) state,upper(w.closure_reason::text) closure_reason FROM viewing_workflows w JOIN applications a ON a.id=w.application_id WHERE a.listing_id=$1::uuid',
        [listing.id],
      )
    ).rows;
    for (const workflow of workflows) {
      assert.equal(workflow.state, 'CLOSED');
      assert.equal(
        workflow.closure_reason,
        workflow.application_id === scenario.selectedId
          ? 'APPLICATION_ACCEPTED'
          : 'LISTING_RENTED',
      );
    }
    const viewings = (
      await client.query(
        'SELECT v.id,v.application_id,upper(v.status::text) status FROM application_viewings v JOIN applications a ON a.id=v.application_id WHERE a.listing_id=$1::uuid',
        [listing.id],
      )
    ).rows;
    for (const expected of scenario.viewings || [])
      assert.equal(
        viewings.find((v) => v.id === expected.id)?.status,
        expected.status,
      );
    const proposals = (
      await client.query(
        "SELECT p.id,p.resolution FROM viewing_proposals p JOIN viewing_workflows w ON w.id=p.workflow_id JOIN applications a ON a.id=w.application_id WHERE a.listing_id=$1::uuid AND p.resolution='pending'",
        [listing.id],
      )
    ).rows;
    assert.equal(proposals.length, 0);
    if (scenario.name === 'lifecycle') {
      assert.equal(scenario.viewings.length, 2);
      assert.ok(
        scenario.viewingCases.future &&
          scenario.viewingCases.pending &&
          scenario.viewingCases.started,
      );
      const pending = (
        await client.query(
          'SELECT resolution FROM viewing_proposals WHERE id=$1::uuid',
          [scenario.viewingCases.pending],
        )
      ).rows[0];
      assert.equal(pending.resolution, 'closed');
      if (nonce === 'final') assert.equal(scenario.notifications.length, 7);
      assert.ok(scenario.events.length >= 4);
    }
    report.observations.push({
      scenario: scenario.name,
      listing,
      applications: apps,
      activities,
      notifications,
      workflows,
      viewings,
      outbox,
    });
  }
}
module.exports = { observeRental };
