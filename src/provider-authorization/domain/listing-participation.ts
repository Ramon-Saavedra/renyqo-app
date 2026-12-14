import type { Prisma } from '../../generated/prisma/client';

export function providerListingParticipant(
  member: { workspaceId: string; membershipId: string; role: string },
  listing: {
    workspaceId: string;
    responsibleMembershipId: string;
    status: string;
  },
): boolean {
  return (
    member.workspaceId === listing.workspaceId &&
    (member.role === 'OWNER' ||
      (member.role === 'AGENT' &&
        listing.status !== 'RETIRED' &&
        member.membershipId === listing.responsibleMembershipId))
  );
}

// Caller must already own an authorized scoped read/write transaction. A global
// User ID is actor attribution, never Listing ownership or a bootstrap credential.
export async function hasListingParticipation(
  tx: Prisma.TransactionClient,
  userId: string,
  listing: {
    workspaceId: string;
    responsibleMembershipId: string;
    status: string;
  },
) {
  const [row] = await tx.$queryRaw<
    { workspaceId: string; membershipId: string; role: string }[]
  >`
    SELECT m.workspace_id AS "workspaceId",m.id AS "membershipId",m.role::text AS role
      FROM workspace_memberships m JOIN users u ON u.id=m.user_id
      WHERE m.workspace_id=${listing.workspaceId}::uuid AND m.workspace_id=current_workspace_id()
      AND m.user_id=${userId}::uuid AND m.status='ACTIVE' AND u.status='active'
      LIMIT 1`;
  return !!row && providerListingParticipant(row, listing);
}
