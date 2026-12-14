import {
  eligibleProviderRecipient,
  type ProviderRecipient,
} from './provider-delivery.policy';

const row: ProviderRecipient = {
  userId: 'user',
  listingId: 'listing',
  workspaceId: 'workspace',
  membershipId: 'agent',
  role: 'AGENT',
  status: 'ACTIVE',
  membershipRevision: 1,
  ownershipRevision: 1,
  lifecycle: 'ACTIVE',
  responsibleMembershipId: 'agent',
  listingStatus: 'PUBLISHED',
  applicationStatus: 'ACTIVE',
  activeAt: new Date(),
};
describe('Provider delivery reuses current capability and listing/application policies', () => {
  it.each(['OWNER', 'AGENT'] as const)(
    'permits authorized %s without actor exclusion for invalidation',
    (role) => {
      expect(
        eligibleProviderRecipient({ ...row, role }, 'conversation.read'),
      ).toBe(true);
    },
  );
  it.each([
    { status: 'SUSPENDED' },
    { status: 'REMOVED' },
    { membershipRevision: 0 },
    { ownershipRevision: 0 },
    { responsibleMembershipId: 'other' },
    { listingStatus: 'RETIRED' },
    { applicationStatus: 'WAITING' },
    { applicationStatus: 'WITHDRAWN', activeAt: null },
  ])('fails closed for %j', (facts) => {
    expect(
      eligibleProviderRecipient(
        { ...row, ...facts } as ProviderRecipient,
        'conversation.read',
      ),
    ).toBe(false);
  });
  it('retains OWNER history and redacts hidden application routing to listing-only hints', () => {
    expect(
      eligibleProviderRecipient(
        { ...row, role: 'OWNER', listingStatus: 'RETIRED' },
        'viewing.read',
      ),
    ).toBe(true);
    expect(
      eligibleProviderRecipient(
        { ...row, applicationStatus: 'WAITING' },
        'application.read',
        false,
      ),
    ).toBe(true);
    expect(
      eligibleProviderRecipient(
        { ...row, applicationStatus: 'WAITING' },
        'conversation.read',
      ),
    ).toBe(false);
  });
});
