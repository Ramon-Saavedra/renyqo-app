import type { Prisma, PrismaClient } from '../src/generated/prisma/client';
import { installTenantContext } from '../src/provider-tenancy/tenant-context';
import { ActorSnapshotCapture } from '../src/member-presentation/actor-snapshot.capture';

// Privileged fixture seeding only. New provider rows still pass the real capture
// trigger; this helper never disables protections or manufactures legacy rows.
export function createMessageFixture(
  db: Pick<PrismaClient, '$transaction'>,
  input: { data: Prisma.ApplicationMessageUncheckedCreateInput },
) {
  return db.$transaction(async (tx) => {
    const conversation = await tx.applicationConversation.findUniqueOrThrow({
      where: { id: input.data.conversationId },
      select: {
        application: {
          select: {
            listing: {
              select: {
                workspaceId: true,
                responsibleMembershipId: true,
              },
            },
          },
        },
      },
    });
    const listing = conversation.application.listing;
    await installTenantContext(tx, listing.workspaceId);
    if (input.data.senderType !== 'PROVIDER')
      return tx.applicationMessage.create(input);
    const member = await tx.workspaceMembership.findUniqueOrThrow({
      where: { id: listing.responsibleMembershipId },
    });
    await new ActorSnapshotCapture().capture(tx, {
      workspaceId: listing.workspaceId,
      membershipId: member.id,
      userId: member.userId,
    });
    return tx.applicationMessage.create({
      data: {
        ...input.data,
        senderMembershipId: member.id,
      },
    });
  });
}
