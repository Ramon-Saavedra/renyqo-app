const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  assertNotificationContext,
} = require('./container/observation/notification-context.cjs');
test('notification corroboration accepts canonical team delivery and rejects tenant, principal and Applicant identity leakage', () => {
  const data = {
    applications: [{ id: 'app', applicant_id: 'applicant' }],
    memberships: [
      { id: 'member', user_id: 'provider', workspace_id: 'workspace' },
    ],
    notifications: [
      {
        application_id: 'app',
        source_activity_id: 'activity',
        recipient_id: 'provider',
        recipient_side: 'PROVIDER',
        workspace_id: 'workspace',
        recipient_membership_id: 'member',
      },
    ],
  };
  assert.doesNotThrow(() => assertNotificationContext(data));
  for (const change of [
    { workspace_id: 'foreign' },
    { recipient_id: 'another' },
    { recipient_side: 'APPLICANT' },
  ]) {
    assert.throws(() =>
      assertNotificationContext({
        ...data,
        notifications: [{ ...data.notifications[0], ...change }],
      }),
    );
  }
  assert.throws(() =>
    assertNotificationContext({
      ...data,
      notifications: [...data.notifications, ...data.notifications],
    }),
  );
});
const { assertViewings } = require('./container/observation/viewings.cjs');
function sample() {
  return {
    scenario: {
      applications: [{ id: 'app' }],
      appointment: 'appointment',
      workflowRevision: 6,
      proposalResolutions: ['ACCEPTED'],
    },
    data: {
      workflows: [
        {
          id: 'workflow',
          application_id: 'app',
          revision: 6,
          state: 'OPEN',
          pending_proposal_id: null,
          confirmed_appointment_id: 'appointment',
        },
      ],
      proposals: [
        {
          id: 'proposal',
          workflow_id: 'workflow',
          round: 1,
          resolution: 'ACCEPTED',
        },
      ],
      viewings: [
        { id: 'appointment', application_id: 'app', status: 'ACCEPTED' },
      ],
      outcomes: [],
      interests: [],
      consequences: [],
      positions: [],
    },
  };
}
test('viewing corroboration rejects stale revision and orphaned pending proposals', () => {
  const { scenario, data } = sample();
  assert.doesNotThrow(() => assertViewings(scenario, data));
  data.workflows[0].revision = 5;
  assert.throws(() => assertViewings(scenario, data));
  data.workflows[0].revision = 6;
  data.proposals.push({
    id: 'orphan',
    workflow_id: 'workflow',
    round: 2,
    resolution: 'PENDING',
  });
  assert.throws(() => assertViewings(scenario, data));
});
test('viewing corroboration rejects duplicate commitments and altered negotiation history', () => {
  const { scenario, data } = sample();
  data.viewings.push({
    id: 'duplicate',
    application_id: 'app',
    status: 'ACCEPTED',
  });
  assert.throws(() => assertViewings(scenario, data));
  data.viewings.pop();
  data.proposals[0].resolution = 'DECLINED';
  assert.throws(() => assertViewings(scenario, data));
});
test('attendance correction must reverse its exact original outcome and restore order', () => {
  const { scenario, data } = sample();
  scenario.consequence = 'corrected';
  scenario.positionRestored = '10';
  data.outcomes = [
    { id: 'first', viewing_id: 'appointment', revision: 1 },
    {
      id: 'corrected',
      viewing_id: 'appointment',
      revision: 2,
      correction_reason: 'Reviewed attendance',
    },
  ];
  data.consequences = [
    {
      application_id: 'app',
      outcome_id: 'first',
      corrected_by_outcome_id: 'corrected',
      position_restored: true,
    },
  ];
  data.positions = [{ application_id: 'app', position: '10' }];
  assert.doesNotThrow(() => assertViewings(scenario, data));
  data.consequences[0].corrected_by_outcome_id = 'unrelated';
  assert.throws(() => assertViewings(scenario, data));
  data.consequences[0].corrected_by_outcome_id = 'corrected';
  data.positions[0].position = '11';
  assert.throws(() => assertViewings(scenario, data));
});
