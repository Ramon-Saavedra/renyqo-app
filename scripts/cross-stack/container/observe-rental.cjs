const fs = require('node:fs');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { Pool } = createRequire('/app/package.json')('pg');
const { assertRentalEvent } = require('./rental-event-evidence.cjs');
async function observe() {
  const url = new URL(process.env.OBSERVER_DATABASE_URL);
  assert.equal(url.hostname, 'db');
  assert.equal(url.pathname, '/renyqo_e2e');
  assert.equal(url.username, 'cross_stack_observer');
  const pool = new Pool({
    connectionString: url.toString(),
    max: 1,
    connectionTimeoutMillis: 5000,
  });
  const client = await pool.connect();
  const { nonce, requestId } = JSON.parse(
    fs.readFileSync('/private/observer-request.json', 'utf8'),
  );
  assert.ok(['preflight', 'offline', 'final'].includes(nonce));
  assert.match(requestId, /^[a-f0-9-]{36}$/);
  const report = {
    passed: false,
    run: process.env.CROSS_RUN,
    nonce,
    requestId,
    observations: [],
  };
  try {
    // Prove ACL denial even when a session explicitly requests READ WRITE.
    await client.query('BEGIN READ WRITE');
    let denied;
    try {
      await client.query('UPDATE public.listings SET title=title WHERE false');
    } catch (error) {
      denied = error.code;
    }
    await client.query('ROLLBACK');
    assert.equal(
      denied,
      '42501',
      'database ACLs must deny DML independently of transaction settings',
    );
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await client.query("SET LOCAL statement_timeout = '5s'");
    const identity = (
      await client.query(
        "SELECT current_database() db, current_user actor, current_setting('transaction_read_only') readonly, current_setting('transaction_isolation') isolation",
      )
    ).rows[0];
    assert.deepEqual(identity, {
      db: 'renyqo_e2e',
      actor: 'cross_stack_observer',
      readonly: 'on',
      isolation: 'repeatable read',
    });
    assert.deepEqual(
      (await client.query('SELECT run FROM cross_stack.run_identity')).rows,
      [{ run: report.run }],
    );
    const dangerous = await client.query(
      `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('public','cross_stack') AND c.relkind IN ('r','p','v') AND (has_table_privilege(c.oid,'INSERT') OR has_table_privilege(c.oid,'UPDATE') OR has_table_privilege(c.oid,'DELETE') OR has_table_privilege(c.oid,'TRUNCATE'))`,
    );
    assert.equal(
      dangerous.rowCount,
      0,
      'observer must have no effective DML grants',
    );
    const functions = await client.query(
      "SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN ('public','cross_stack') AND p.prosecdef AND has_function_privilege(p.oid,'EXECUTE')",
    );
    assert.equal(
      functions.rowCount,
      0,
      'observer must not execute privileged application functions',
    );
    report.identity = identity;
    report.dmlDenied = denied;
    const proof =
      nonce === 'preflight'
        ? { run: report.run, scenarios: [] }
        : JSON.parse(fs.readFileSync('/private/rental-proof.json', 'utf8'));
    assert.equal(proof.run, report.run);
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
          'SELECT id,status,rented_at FROM listings WHERE id=$1::uuid',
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
          'SELECT id,recipient_id,source_activity_id,upper(type::text) type,created_at FROM notifications WHERE listing_id=$1::uuid',
          [listing.id],
        )
      ).rows;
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
      assert.equal(
        notifications.filter((n) => n.recipient_id === scenario.providerId)
          .length,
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
    await client.query('COMMIT');
    report.passed = true;
    report.completedAt = new Date().toISOString();
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    client.release();
    await pool.end();
    fs.writeFileSync(
      `/evidence/observer-${nonce}.json`,
      JSON.stringify(report, null, 2),
    );
  }
}
observe().catch((error) => {
  console.error(
    JSON.stringify({
      signal: 'RENTAL_OBSERVER_FAILED',
      code: error.code || error.name,
      message: error.message,
    }),
  );
  process.exitCode = 1;
});
