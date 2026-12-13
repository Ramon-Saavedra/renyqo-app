import { providerDecision } from './verification-aggregate';
import { memberActorSnapshot } from '../member-presentation/actor-snapshot.contract';

const snapshot = {
  snapshotVersion: 1,
  actorUserId: '00000000-0000-4000-8000-000000000001',
  actorMembershipId: '00000000-0000-4000-8000-000000000002',
  actorWorkspaceId: '00000000-0000-4000-8000-000000000003',
  actorRoleAtTime: 'AGENT',
  actorDisplayNameAtTime: 'Historical name',
  actorColorAtTime: 'ROYAL_BLUE',
  capturedAt: '2026-12-01T10:00:00.000Z',
};
const decision = {
  id: 'decision',
  outcome: 'WAIVED',
  evidenceFileId: null,
  reason: 'Reason',
  actorUserId: snapshot.actorUserId,
  decidedAt: new Date(snapshot.capturedAt),
  previousDecisionId: null,
};

describe('Provider verification decision attribution', () => {
  it('uses the captured evidence without current profile resolution', () => {
    expect(
      providerDecision({ ...decision, actorSnapshot: snapshot })?.actor,
    ).toEqual({
      state: 'CAPTURED',
      snapshot: memberActorSnapshot(snapshot),
    });
    expect(providerDecision(null)).toBeNull();
  });
  it.each([
    undefined,
    null,
    {},
    { ...snapshot, snapshotVersion: 2 },
    { ...snapshot, actorColorAtTime: 'invalid' },
  ])(
    'keeps absent or malformed evidence explicitly unattributed (%j)',
    (actorSnapshot) => {
      expect(providerDecision({ ...decision, actorSnapshot })?.actor).toEqual({
        state: 'LEGACY_UNSNAPSHOTTED',
        snapshot: null,
      });
    },
  );
});
