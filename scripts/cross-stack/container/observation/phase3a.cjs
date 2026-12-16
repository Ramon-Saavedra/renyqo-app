const assert = require('node:assert/strict');
const {
  assertNotificationContext,
  membershipsSql,
} = require('./notification-context.cjs');
const queries = {
  applications:
    'SELECT id,applicant_id,upper(status::text) status,upper(public_reason::text) public_reason,active_at,withdrawn_at,rejected_at,queue_order::text FROM applications WHERE listing_id=$1::uuid',
  activities:
    'SELECT aa.id,aa.application_id,upper(aa.type::text) type,upper(aa.actor_type::text) actor_type,upper(aa.visibility::text) visibility,aa.actor_user_id,aa.occurred_at,aa.payload FROM application_activities aa JOIN applications a ON a.id=aa.application_id WHERE a.listing_id=$1::uuid',
  notifications:
    'SELECT n.id,n.application_id,n.recipient_id,upper(n.recipient_side::text) recipient_side,n.workspace_id,n.recipient_membership_id,n.source_activity_id,upper(n.type::text) type FROM notifications n WHERE n.listing_id=$1::uuid',
  memberships: membershipsSql,
  positions:
    'SELECT application_id,position::text,revision FROM application_consideration_positions WHERE listing_id=$1::uuid',
  workflows:
    'SELECT w.id,w.application_id,w.revision,upper(w.state::text) state,upper(w.closure_reason::text) closure_reason,w.pending_proposal_id,w.confirmed_appointment_id FROM viewing_workflows w JOIN applications a ON a.id=w.application_id WHERE a.listing_id=$1::uuid',
  proposals:
    'SELECT p.id,p.workflow_id,p.round,upper(p.resolution::text) resolution FROM viewing_proposals p JOIN viewing_workflows w ON w.id=p.workflow_id JOIN applications a ON a.id=w.application_id WHERE a.listing_id=$1::uuid',
  viewings:
    'SELECT v.id,v.application_id,upper(v.status::text) status,v.cancelled_at FROM application_viewings v JOIN applications a ON a.id=v.application_id WHERE a.listing_id=$1::uuid',
  outcomes:
    'SELECT o.id,o.viewing_id,o.revision,upper(o.outcome::text) outcome,upper(o.absence_side::text) absence_side,o.correction_reason FROM application_viewing_outcomes o JOIN application_viewings v ON v.id=o.viewing_id JOIN applications a ON a.id=v.application_id WHERE a.listing_id=$1::uuid',
  interests:
    'SELECT i.viewing_id,upper(i.interest::text) interest FROM application_viewing_interests i JOIN application_viewings v ON v.id=i.viewing_id JOIN applications a ON a.id=v.application_id WHERE a.listing_id=$1::uuid',
  consequences:
    'SELECT c.application_id,c.outcome_id,c.corrected_by_outcome_id,c.position_restored FROM application_no_show_consequences c WHERE c.listing_id=$1::uuid',
  outbox:
    'SELECT o.id,o.type,o.application_id,o.payload FROM outbox_events o JOIN applications a ON a.id=o.application_id WHERE a.listing_id=$1::uuid',
};
async function observePhase3a(client, proof, nonce, report) {
  for (const s of proof.scenarios) {
    try {
      const data = {};
      for (const [name, sql] of Object.entries(queries))
        data[name] = (await client.query(sql, [s.listingId])).rows;
      const expected = s.applications;
      assert.equal(data.applications.length, expected.length);
      for (const app of expected) {
        const actual = data.applications.find((a) => a.id === app.id);
        assert.ok(actual);
        assert.equal(actual.status, app.status);
        if (app.reason !== undefined)
          assert.equal(actual.public_reason, app.reason);
        if (app.activeAtNull) assert.equal(actual.active_at, null);
      }
      assert.ok(
        data.applications.filter((a) => a.status === 'ACTIVE').length <= 5,
      );
      if (s.name.startsWith('restore-')) {
        const restored = data.applications.find(
          (a) => a.id === s.applications[0].id,
        );
        assert.equal(restored.rejected_at, null);
        if (s.name === 'restore-waiting') {
          assert.ok(
            s.baselineQueues.every(
              (a) => BigInt(restored.queue_order) > BigInt(a.queueOrder),
            ),
            'restoration joins the tail of admission order',
          );
          assert.equal(
            data.positions.find((p) => p.application_id === restored.id)
              .position,
            s.baselinePositions.find((p) => p.applicationId === restored.id)
              .position,
            'WAITING restoration preserves historical consideration token',
          );
        } else {
          assert.ok(restored.active_at);
          const position = data.positions.find(
            (p) => p.application_id === restored.id,
          );
          assert.ok(
            s.baselinePositions.every(
              (p) => BigInt(position.position) > BigInt(p.position),
            ),
            'ACTIVE restoration joins the tail of consideration order',
          );
        }
      }
      const promotions = data.activities.filter(
        (a) => a.type === 'APPLICATION_PROMOTED_TO_ACTIVE',
      );
      assert.deepEqual(
        promotions.map((a) => a.application_id).sort(),
        [...s.promotions].sort(),
      );
      for (const h of s.history)
        assert.ok(
          data.activities.some(
            (a) =>
              a.id === h.id &&
              a.type === h.type &&
              new Date(a.occurred_at).toISOString() === h.occurredAt,
          ),
        );
      for (const expected of s.effects || [])
        assert.equal(
          data.activities.filter(
            (a) =>
              a.application_id === expected.applicationId &&
              a.type === expected.type,
          ).length,
          expected.count,
        );
      for (const e of s.events || [])
        assert.ok(
          data.outbox.some(
            (o) =>
              o.id === e.eventId &&
              o.application_id === e.applicationId &&
              o.type === e.type,
          ),
        );
      assertNotificationContext(data);
      const providerUserIds = [
        ...new Set(data.memberships.map((m) => m.user_id)),
      ];
      const notifiable = new Set([
        'APPLICATION_REJECTED',
        'APPLICATION_RESTORED',
        'APPLICATION_WITHDRAWN',
        'APPLICATION_PROMOTED_TO_ACTIVE',
        'VIEWING_PROPOSED',
        'VIEWING_ACCEPTED',
        'VIEWING_DECLINED',
        'VIEWING_CHANGE_REQUESTED',
        'VIEWING_REPLACEMENT_PROPOSED',
        'VIEWING_CANCELLED',
        'VIEWING_COMPLETED',
        'VIEWING_NO_SHOW',
        'VIEWING_OUTCOME_CORRECTED',
        'VIEWING_INTEREST_CONFIRMED',
      ]);
      for (const activity of data.activities) {
        // Historical prerequisites precede the observed UI journey.
        if (s.history.some((h) => h.id === activity.id)) continue;
        if (
          activity.visibility === 'INTERNAL' ||
          !notifiable.has(activity.type) ||
          (activity.type === 'VIEWING_DECLINED' &&
            activity.payload?.counterproposal)
        )
          continue;
        let expected = 0;
        if (
          activity.actor_type !== 'APPLICANT' &&
          activity.visibility !== 'PROVIDER'
        )
          expected += 1;
        if (activity.visibility !== 'APPLICANT') {
          for (const userId of providerUserIds) {
            if (userId === activity.actor_user_id) continue;
            expected += 1;
          }
        }
        assert.equal(
          data.notifications.filter((n) => n.source_activity_id === activity.id)
            .length,
          expected,
          activity.type + ' notification policy',
        );
      }
      for (const n of s.notifications || [])
        assert.ok(
          data.notifications.some(
            (actual) =>
              actual.id === n.id &&
              actual.source_activity_id === n.sourceActivityId,
          ),
        );
      if (s.closedWorkflow) {
        const w = data.workflows.find(
          (w) => w.application_id === s.closedWorkflow,
        );
        assert.equal(w.state, 'CLOSED');
        assert.equal(w.pending_proposal_id, null);
        assert.equal(w.confirmed_appointment_id, null);
      }
      if (s.appointment) require('./viewings.cjs').assertViewings(s, data);
      report.observations.push({ scenario: s.name, ...data });
    } catch (error) {
      report.errors.push(`${s.name}: ${error.message}`);
    }
  }
}
module.exports = { observePhase3a, queries };
