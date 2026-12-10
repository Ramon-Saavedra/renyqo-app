const assert = require('node:assert/strict');
function assertViewings(s, data) {
  if (s.supersededAppointment)
    assert.equal(
      data.viewings.find((v) => v.id === s.supersededAppointment)?.status,
      'SUPERSEDED',
    );
  const workflow = data.workflows.find(
    (w) => w.application_id === s.applications[0].id,
  );
  if (s.emptyWorkflow) {
    assert.equal(workflow.state, 'OPEN');
    assert.equal(workflow.pending_proposal_id, null);
    assert.equal(workflow.confirmed_appointment_id, null);
  }
  if (s.workflowRevision !== undefined)
    assert.equal(workflow.revision, s.workflowRevision);
  const proposals = data.proposals.filter((p) => p.workflow_id === workflow.id);
  const pending = proposals.filter((p) => p.resolution === 'PENDING');
  assert.deepEqual(
    pending.map((p) => p.id),
    workflow.pending_proposal_id ? [workflow.pending_proposal_id] : [],
    'no orphaned pending proposals',
  );
  const commitments = data.viewings.filter(
    (v) =>
      v.application_id === workflow.application_id && v.status === 'ACCEPTED',
  );
  assert.deepEqual(
    commitments.map((v) => v.id),
    workflow.confirmed_appointment_id
      ? [workflow.confirmed_appointment_id]
      : [],
    'single authoritative commitment',
  );
  if (s.proposalResolutions)
    assert.deepEqual(
      proposals.sort((a, b) => a.round - b.round).map((p) => p.resolution),
      s.proposalResolutions,
    );
  const outcomes = data.outcomes.filter((o) => o.viewing_id === s.appointment);
  if (s.outcomes)
    assert.deepEqual(
      outcomes
        .sort((a, b) => a.revision - b.revision)
        .map((o) => ({
          revision: o.revision,
          outcome: o.outcome,
          absenceSide: o.absence_side,
        })),
      s.outcomes,
    );
  if (s.interest)
    assert.equal(
      data.interests.find((i) => i.viewing_id === s.appointment)?.interest,
      s.interest,
    );
  if (s.consequence === 'corrected') {
    const c = data.consequences.find(
      (c) => c.application_id === s.applications[0].id,
    );
    assert.ok(c?.corrected_by_outcome_id);
    assert.equal(c.position_restored, true);
    assert.equal(c.outcome_id, outcomes.find((o) => o.revision === 1).id);
    assert.equal(
      c.corrected_by_outcome_id,
      outcomes.find((o) => o.revision === 2).id,
    );
    assert.ok(outcomes.find((o) => o.revision === 2).correction_reason);
  }
  if (s.consequence === 'none') assert.equal(data.consequences.length, 0);
  if (s.positionRestored) {
    const p = data.positions.find(
      (p) => p.application_id === s.applications[0].id,
    );
    assert.equal(p.position, s.positionRestored);
  }
}
module.exports = { assertViewings };
