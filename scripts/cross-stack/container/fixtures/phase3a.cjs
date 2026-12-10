const { randomUUID } = require('node:crypto');
const { phase3aScenarios } = require('../suites.cjs');
const { endedAppointment } = require('./viewing.cjs');
async function provision(prisma, deps, manifest) {
  for (const name of phase3aScenarios) {
    if (!manifest.scenarios[name]) continue;
    const actors = manifest.scenarios[name];
    const old = new Date(Date.now() - 3 * 86400000);
    const listingId = randomUUID(),
      membershipId = actors.provider.membershipId,
      workspaceId = actors.provider.workspaceId;
    const data = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.workspace_id',${workspaceId},true),set_config('app.tenant_xid',pg_current_xact_id()::text,true)`;
        await tx.$executeRaw`SELECT lock_workspace_ownership_revision(${workspaceId}::uuid,1)`;
        await tx.listing.create({
          data: {
            id: listingId,
            workspaceId,
            createdByMembershipId: membershipId,
            responsibleMembershipId: membershipId,
            displayOrder: 1,
            title: `Cross 3A ${name} ${listingId.slice(0, 8)}`,
            city: 'Berlin',
            zip: '10115',
            street: 'Synthetic Straße 1',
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
            newMembershipId: membershipId,
            reason: 'INITIAL',
            initiatedByMembershipId: membershipId,
            commandId: randomUUID(),
          },
        });
        const apps = [];
        for (let i = 1; i <= 7; i++) {
          const status = i <= 5 ? 'ACTIVE' : 'WAITING';
          const app = await tx.application.create({
            data: {
              listingId,
              applicantId: actors[`a${i}`].id,
              status,
              activeAt: i <= 5 ? old : null,
              createdAt: new Date(old.getTime() + i),
            },
          });
          await tx.applicationActivity.create({
            data: {
              applicationId: app.id,
              type: 'APPLICATION_SUBMITTED',
              actorType: 'APPLICANT',
              actorUserId: app.applicantId,
              visibility: i <= 5 ? 'BOTH' : 'APPLICANT',
              occurredAt: old,
              payload: { initialStatus: status },
            },
          });
          apps.push({ ...app, queueOrder: app.queueOrder.toString() });
        }
        if (name.startsWith('restore-')) {
          const rejectedAt = new Date(Date.now() - 120000);
          await tx.application.update({
            where: { id: apps[0].id },
            data: {
              status: 'REJECTED',
              rejectedAt,
              publicReason: 'NOT_SELECTED',
            },
          });
          await tx.applicationActivity.create({
            data: {
              applicationId: apps[0].id,
              type: 'APPLICATION_REJECTED',
              actorType: 'PROVIDER',
              actorUserId: actors.provider.id,
              visibility: 'BOTH',
              occurredAt: rejectedAt,
              payload: {
                reason: 'NOT_SELECTED',
                fromStatus: 'ACTIVE',
                toStatus: 'REJECTED',
              },
            },
          });
          await tx.listingEvent.create({
            data: {
              listingId,
              applicationId: apps[0].id,
              type: 'REJECTED_BY_PROVIDER',
              source: 'PROVIDER',
              actorUserId: actors.provider.id,
              reason: 'NOT_SELECTED',
              occurredAt: rejectedAt,
              payload: { fromStatus: 'ACTIVE', toStatus: 'REJECTED' },
            },
          });
          if (name === 'restore-active') {
            for (const app of apps.slice(5))
              await tx.application.update({
                where: { id: app.id },
                data: { status: 'WITHDRAWN' },
              });
          } else
            await tx.application.update({
              where: { id: apps[5].id },
              data: { status: 'ACTIVE', activeAt: old },
            });
        }
        let appointment = null;
        if (
          name.startsWith('interest-') ||
          name.startsWith('noshow-') ||
          name.startsWith('restore-')
        )
          appointment = await endedAppointment(
            tx,
            apps[0].id,
            old,
            name.startsWith('restore-'),
          );
        const positions = await tx.applicationConsiderationPosition.findMany({
          where: { listingId },
          orderBy: { position: 'asc' },
        });
        const history = await tx.applicationActivity.findMany({
          where: { applicationId: { in: apps.map((a) => a.id) } },
          select: { id: true, type: true, occurredAt: true },
        });
        const current = await tx.application.findMany({ where: { listingId } });
        return {
          listing,
          applications: apps.map((a) => ({
            ...current.find((c) => c.id === a.id),
            queueOrder: current
              .find((c) => c.id === a.id)
              .queueOrder.toString(),
          })),
          appointment,
          positions: positions.map((p) => ({
            ...p,
            position: p.position.toString(),
          })),
          history,
        };
      },
      { isolationLevel: 'Serializable', timeout: 30000 },
    );
    actors.preconditions = data;
  }
}
module.exports = { provision };
