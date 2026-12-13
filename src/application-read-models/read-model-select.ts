import type { Prisma } from '../generated/prisma/client';
import { currentMemberSelect } from '../member-presentation/current-member.contract';

export const compactListingSelect = {
  id: true,
  title: true,
  city: true,
  coldRent: true,
  status: true,
} satisfies Prisma.ListingSelect;

// Provider-only header selection. Shared/Applicant selections stay minimal.
export const providerCompactListingSelect = {
  ...compactListingSelect,
  workspaceId: true,
  responsibleMembershipId: true,
  responsibleMembership: { select: currentMemberSelect },
} satisfies Prisma.ListingSelect;

export const readModelApplicationSelect = {
  id: true,
  applicantId: true,
  listingId: true,
  status: true,
  activeAt: true,
  createdAt: true,
  rejectedAt: true,
  withdrawnAt: true,
  publicReason: true,
  listing: { select: compactListingSelect },
} satisfies Prisma.ApplicationSelect;

export const providerApplicationSelect = {
  ...readModelApplicationSelect,
  applicant: {
    select: {
      name: true,
      profile: { select: { peopleCount: true, introduction: true } },
    },
  },
} satisfies Prisma.ApplicationSelect;

export type ReadModelApplication = Prisma.ApplicationGetPayload<{
  select: typeof readModelApplicationSelect;
}>;
export type ProviderReadModelApplication = Prisma.ApplicationGetPayload<{
  select: typeof providerApplicationSelect;
}>;
