import { ProviderCompactListingDto } from './provider-compact-listing.dto';
import { CompactListingDto } from './read-model-response.dto';

const listing = {
  id: 'listing',
  title: 'Title',
  city: 'Berlin',
  coldRent: 1000,
  status: 'DRAFT' as const,
  workspaceId: 'workspace',
  responsibleMembershipId: 'member',
  responsibleMembership: {
    id: 'member',
    workspaceId: 'workspace',
    displayColor: 'INDIGO',
    status: 'ACTIVE' as const,
    user: { name: 'Current member', email: 'private@example.test' },
  },
};

describe('Provider-only compact listing identity', () => {
  it('projects only minimal current responsibility', () => {
    const dto = new ProviderCompactListingDto(listing);
    expect(dto.responsibleMember).toEqual({
      membershipId: 'member',
      workspaceId: 'workspace',
      displayName: 'Current member',
      colorId: 'INDIGO',
    });
    expect(JSON.stringify(dto)).not.toContain('private@example.test');
    expect(dto).not.toHaveProperty('responsibleMembership');
  });
  it('does not contaminate the shared/Applicant header even with an enriched source', () => {
    const shared = new CompactListingDto(listing);
    for (const key of [
      'responsibleMember',
      'responsibleMembershipId',
      'workspaceId',
    ])
      expect(shared).not.toHaveProperty(key);
    expect(
      new ProviderCompactListingDto({
        ...listing,
        responsibleMembership: {
          ...listing.responsibleMembership,
          workspaceId: 'foreign',
        },
      }).responsibleMember,
    ).toBeNull();
  });
});
