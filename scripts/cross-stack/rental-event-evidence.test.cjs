const { test } = require('node:test');
const assert = require('node:assert/strict');
const { assertRentalEvent } = require('./container/rental-event-evidence.cjs');
const event = { eventId: 'event', applicationId: 'application' };
const stored = {
  id: 'event',
  type: 'application.lifecycle.changed',
  application_id: 'application',
  deduplication_key: '42:application:application.lifecycle.changed',
  xmin: '9001',
};
const activity = { application_id: 'application', transaction_id: '42' };
test('correlates original rental transaction despite dispatcher writes and xid epochs', () => {
  assertRentalEvent(event, stored, activity);
  assertRentalEvent(
    event,
    {
      ...stored,
      deduplication_key: '4294967338:application:application.lifecycle.changed',
    },
    activity,
  );
});
test('rejects another transaction, recipient or event even when timestamps could coincide', () => {
  for (const change of [
    { id: 'another' },
    { deduplication_key: '43:application:application.lifecycle.changed' },
    { application_id: 'foreign' },
    { deduplication_key: '42:foreign:application.lifecycle.changed' },
  ])
    assert.throws(() =>
      assertRentalEvent(event, { ...stored, ...change }, activity),
    );
});
