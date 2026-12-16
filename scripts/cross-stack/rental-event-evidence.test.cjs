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
const {
  assertProviderLifecycleEvents,
} = require('../../test/cross-stack/support/realtime-evidence.cjs');
test('rental Provider delivery requires all authorized active applications and rejects waiting, foreign scope or membership', () => {
  const scope = {
    workspaceId: 'workspace',
    membershipId: 'member',
    listingId: 'listing',
  };
  const event = {
    type: 'application.lifecycle.changed',
    workspaceId: 'workspace',
    membershipId: 'member',
    applicationId: 'active',
    payload: { listingId: 'listing' },
  };
  assert.doesNotThrow(() =>
    assertProviderLifecycleEvents([event], scope, ['active']),
  );
  assert.throws(() => assertProviderLifecycleEvents([], scope, ['active']));
  for (const change of [
    { workspaceId: 'foreign' },
    { membershipId: 'another' },
    { applicationId: 'waiting' },
  ])
    assert.throws(() =>
      assertProviderLifecycleEvents([{ ...event, ...change }], scope, [
        'active',
      ]),
    );
});
const { EventEmitter } = require('node:events');
const {
  capture,
} = require('../../test/cross-stack/support/realtime-evidence.cjs');
test('socket evidence requires the current document and actual workspace binding', () => {
  const page = new EventEmitter();
  const frame = {};
  page.mainFrame = () => frame;
  const evidence = capture(page, 'workspace');
  const open = (workspaceId) => {
    const socket = new EventEmitter();
    socket.url = () =>
      'wss://cross-stack.test:3444/socket.io/?transport=websocket';
    page.emit('websocket', socket);
    socket.emit('framesent', {
      payload: '40/realtime,' + JSON.stringify({ workspaceId }),
    });
    socket.emit('framereceived', { payload: '40/realtime,{"sid":"socket"}' });
    return socket;
  };
  open(undefined);
  assert.equal(evidence.connected, false);
  const prior = open('workspace');
  assert.equal(evidence.connected, true);
  page.emit('request', {
    isNavigationRequest: () => false,
    frame: () => frame,
  });
  assert.equal(evidence.connected, true);
  page.emit('request', { isNavigationRequest: () => true, frame: () => frame });
  assert.equal(evidence.connected, false);
  prior.emit('framereceived', { payload: '40/realtime,{"sid":"old"}' });
  assert.equal(evidence.connected, false);
  open('workspace');
  prior.emit('close');
  assert.equal(evidence.connected, true);
});
