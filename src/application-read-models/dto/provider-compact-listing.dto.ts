import type { Prisma } from '../../generated/prisma/client';
import { currentMemberIdentity } from '../../member-presentation/current-member.contract';
import type { providerCompactListingSelect } from '../read-model-select';
import { CompactListingDto } from './read-model-response.dto';

type ProviderListingHeader = Prisma.ListingGetPayload<{
  select: typeof providerCompactListingSelect;
}>;

/** Never used for Applicant/shared headers. */
export class ProviderCompactListingDto extends CompactListingDto {
  readonly responsibleMembershipId: string;
  readonly responsibleMember;

  constructor(listing: ProviderListingHeader, imageUrl: string | null = null) {
    super(listing, imageUrl);
    this.responsibleMembershipId = listing.responsibleMembershipId;
    this.responsibleMember = currentMemberIdentity(
      listing.responsibleMembership,
      {
        workspaceId: listing.workspaceId,
        membershipId: listing.responsibleMembershipId,
      },
    );
  }
}
