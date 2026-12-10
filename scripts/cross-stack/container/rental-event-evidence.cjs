const assert = require('node:assert/strict');
function assertRentalEvent(event, stored, activity) {
  assert.ok(stored && activity);
  assert.equal(stored.id, event.eventId);
  assert.equal(stored.type, 'application.lifecycle.changed');
  assert.equal(stored.application_id, event.applicationId);
  assert.equal(activity.application_id, event.applicationId);
  const [transaction, applicationId, type] =
    stored.deduplication_key.split(':');
  assert.match(transaction, /^[0-9]+$/);
  assert.equal(applicationId, event.applicationId);
  assert.equal(type, 'application.lifecycle.changed');
  // Dispatch updates outbox xmin. The immutable producer key retains the
  // original full txid; the append-only activity retains its 32-bit xmin.
  assert.equal(
    (BigInt(transaction) % 4294967296n).toString(),
    activity.transaction_id,
  );
}
module.exports = { assertRentalEvent };
