const { test } = require('node:test');
const assert = require('node:assert/strict');
const { observePhase3b } = require('./container/observation/phase3b.cjs');

function client(rowsBySql) {
  return {
    query(sql) {
      if (sql.includes('FROM application_messages')) {
        return { rows: rowsBySql.messages || [] };
      }
      return { rows: rowsBySql.conversation || [] };
    },
  };
}

test('phase3b observer accepts isolation without messages and requires conversation id', async () => {
  const report = { observations: [], errors: [] };
  const applicationId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const conversationId = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  const proof = {
    scenarios: [
      {
        name: 'messaging-tenant-isolation',
        applicationId,
        conversationId,
        agentDenied: true,
      },
    ],
  };
  await observePhase3b(
    client({
      conversation: [{ id: conversationId, application_id: applicationId }],
      messages: [],
    }),
    proof,
    'final',
    report,
  );
  assert.equal(report.errors.length, 0);
  assert.equal(report.observations.length, 1);
});

test('phase3b observer rejects missing conversation', async () => {
  const report = { observations: [], errors: [] };
  const proof = {
    scenarios: [
      {
        name: 'team-messaging-thread',
        applicationId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        conversationId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
      },
    ],
  };
  await observePhase3b(
    client({ conversation: [], messages: [] }),
    proof,
    'final',
    report,
  );
  assert.ok(report.errors.some((e) => e.includes('team-messaging-thread')));
});

test('phase3b observer rejects missing messages even when the conversation exists', async () => {
  const report = { observations: [], errors: [] };
  await observePhase3b(
    client({
      conversation: [{ id: 'conversation', application_id: 'application' }],
      messages: [],
    }),
    {
      scenarios: [
        {
          name: 'realtime-fanout-online',
          conversationId: 'conversation',
          applicationId: 'application',
        },
      ],
    },
    'final',
    report,
  );
  assert.ok(
    report.errors.some((e) => e.includes('exact persisted message count')),
  );
});
