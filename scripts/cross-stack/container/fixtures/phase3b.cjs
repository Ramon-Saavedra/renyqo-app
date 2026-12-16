const { randomUUID } = require('node:crypto');
const { phase3bScenarios } = require('../suites.cjs');
const { endedAppointment } = require('./viewing.cjs');

async function admitAgent(
  tx,
  deps,
  workspaceId,
  userId,
  memberId = randomUUID(),
) {
  const { hash } = deps('./dist/security/opaque-secret').issueSecret(
    'workspace-invitation',
  );
  await tx.user.update({
    where: { id: userId },
    data: { emailVerified: true },
  });
  const commandId = randomUUID();
  const invitationId = randomUUID();
  const reservationId = randomUUID();
  const acceptCommand = randomUUID();
  await tx.$executeRaw`SELECT set_config('app.workspace_id',${workspaceId},true),set_config('app.tenant_xid',pg_current_xact_id()::text,true)`;
  const rows =
    await tx.$queryRaw`SELECT ownership_revision FROM provider_workspaces WHERE id = ${workspaceId}::uuid`;
  const revision = Number(rows[0].ownership_revision);
  await tx.$executeRaw`SELECT lock_workspace_ownership_revision(${workspaceId}::uuid,${revision})`;
  await tx.$executeRaw`
    INSERT INTO workspace_seat_reservations(id,workspace_id,command_id,expires_at)
    VALUES(${reservationId}::uuid,${workspaceId}::uuid,${commandId}::uuid,clock_timestamp()+interval '1 hour')`;
  await tx.$executeRaw`
    INSERT INTO workspace_invitations(id,workspace_id,email,created_by_membership_id,reservation_id,token_hash,
      expires_at,issuer_membership_revision,issuer_auth_version,ownership_revision)
    SELECT ${invitationId}::uuid,${workspaceId}::uuid,account.email,m.id,${reservationId}::uuid,${hash},
      r.expires_at,m.revision,issuer.auth_version,${revision}
    FROM workspace_memberships m JOIN users issuer ON issuer.id=m.user_id
    JOIN users account ON account.id=${userId}::uuid JOIN workspace_seat_reservations r ON r.id=${reservationId}::uuid
    WHERE m.workspace_id=${workspaceId}::uuid AND m.role='OWNER'`;
  await tx.$executeRaw`SELECT admit_workspace_invitation(${invitationId}::uuid,${userId}::uuid,${hash},${acceptCommand}::uuid,${memberId}::uuid)`;
  return memberId;
}

async function provision(prisma, deps, manifest) {
  for (const name of phase3bScenarios) {
    if (!manifest.scenarios[name]) continue;
    const actors = manifest.scenarios[name];
    const passwordHash = await deps('bcrypt').hash(
      actors.provider.password,
      12,
    );
    const old = new Date(Date.now() - 2 * 86400000);
    const listingId = randomUUID();
    const workspaceId = actors.provider.workspaceId;
    const ownerMembershipId = actors.provider.membershipId;
    const agentUser = await prisma.user.create({
      data: {
        role: 'PROVIDER',
        name: `Cross 3B agent ${name}`,
        email: `${randomUUID()}@cross-stack.invalid`,
        passwordHash,
        acceptedTermsAt: old,
        acceptedPrivacyAt: old,
      },
    });
    const agentMembershipId = randomUUID();
    await prisma.$transaction(
      async (tx) => {
        await admitAgent(
          tx,
          deps,
          workspaceId,
          agentUser.id,
          agentMembershipId,
        );
      },
      { isolationLevel: 'Serializable', timeout: 30000 },
    );
    actors.agent = {
      id: agentUser.id,
      email: agentUser.email,
      name: agentUser.name,
      password: actors.provider.password,
      workspaceId,
      membershipId: agentMembershipId,
    };
    const data = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.workspace_id',${workspaceId},true),set_config('app.tenant_xid',pg_current_xact_id()::text,true)`;
        await tx.$executeRaw`SELECT lock_workspace_ownership_revision(${workspaceId}::uuid,1)`;
        await tx.listing.create({
          data: {
            id: listingId,
            workspaceId,
            createdByMembershipId: ownerMembershipId,
            responsibleMembershipId:
              name === 'messaging-tenant-isolation'
                ? ownerMembershipId
                : agentMembershipId,
            displayOrder: 1,
            title: `Cross 3B ${name} ${listingId.slice(0, 8)}`,
            city: 'Berlin',
            zip: '10115',
            street: 'Messaging Straße 1',
            photos: [],
            livingArea: 60,
            rooms: 2,
            bedrooms: 1,
            coldRent: 900,
            minimumHouseholdNetIncome: 2000,
            createdAt: old,
          },
        });
        const listing = await tx.listing.update({
          where: { id: listingId },
          data: { status: 'PUBLISHED', publishedAt: old },
        });
        await tx.listingAssignmentTransition.create({
          data: {
            id: randomUUID(),
            workspaceId,
            listingId,
            sequence: 1,
            newMembershipId:
              name === 'messaging-tenant-isolation'
                ? ownerMembershipId
                : agentMembershipId,
            reason: 'INITIAL',
            initiatedByMembershipId: ownerMembershipId,
            commandId: randomUUID(),
          },
        });
        const application = await tx.application.create({
          data: {
            listingId,
            applicantId: actors.a1.id,
            status: 'ACTIVE',
            activeAt: old,
            createdAt: old,
          },
        });
        await tx.applicationActivity.create({
          data: {
            applicationId: application.id,
            type: 'APPLICATION_SUBMITTED',
            actorType: 'APPLICANT',
            actorUserId: actors.a1.id,
            visibility: 'BOTH',
            occurredAt: old,
            payload: { initialStatus: 'ACTIVE' },
          },
        });
        const conversation = await tx.applicationConversation.create({
          data: {
            applicationId: application.id,
            openedAt: old,
            applicantRepliesEnabled: true,
          },
        });
        if (name === 'lifecycle-viewing-invalidation') {
          await endedAppointment(tx, application.id, old);
        }
        return {
          listing,
          applications: [
            {
              ...application,
              queueOrder: application.queueOrder.toString(),
            },
          ],
          conversationId: conversation.id,
        };
      },
      { isolationLevel: 'Serializable', timeout: 30000 },
    );
    // Keep the assignment intact: denial must prove suspension rather than
    // accidentally passing because this Agent was never responsible.
    if (name === 'membership-revocation') {
      await prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.workspace_id',${workspaceId},true),set_config('app.tenant_xid',pg_current_xact_id()::text,true)`;
          await tx.$executeRaw`SELECT lock_workspace_ownership_revision(${workspaceId}::uuid,1)`;
          await tx.$executeRaw`UPDATE workspace_memberships SET status='SUSPENDED'::"WorkspaceMembershipStatus" WHERE id=${agentMembershipId}::uuid`;
        },
        { isolationLevel: 'Serializable', timeout: 30000 },
      );
    }
    actors.preconditions = data;
  }
}
module.exports = { provision };
