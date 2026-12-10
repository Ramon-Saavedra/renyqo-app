const { randomUUID, createHash } = require('node:crypto');
async function endedAppointment(tx, applicationId, old, closed = false) {
  const startsAt = new Date(Date.now() + (closed ? 2 * 86400000 : -3600000)),
    endsAt = new Date(startsAt.getTime() + 1800000);
  const createdAt = new Date(Date.now() - 2 * 86400000),
    acceptedAt = new Date(createdAt.getTime() + 3600000);
  const w = await tx.viewingWorkflow.create({
    data: {
      applicationId,
      mode: 'CURRENT',
      revision: 2,
      state: closed ? 'CLOSED' : 'OPEN',
      closureReason: closed ? 'APPLICATION_REJECTED' : null,
      closedAt: closed ? new Date(Date.now() - 120000) : null,
      createdAt,
      updatedAt: acceptedAt,
    },
  });
  const key = randomUUID(),
    hash = createHash('sha256').update(key).digest('hex');
  const p = await tx.viewingProposal.create({
    data: {
      workflowId: w.id,
      round: 1,
      proposerSide: 'PROVIDER',
      responderSide: 'APPLICANT',
      startsAt,
      endsAt,
      timeZone: 'Europe/Berlin',
      timing: 'NORMAL',
      responseDeadlineAt: new Date(createdAt.getTime() + 12 * 3600000),
      resolution: 'ACCEPTED',
      resolvedAt: acceptedAt,
      resolvedBy: 'APPLICANT',
      requestKey: key,
      requestHash: hash,
      createdAt,
    },
  });
  const v = await tx.applicationViewing.create({
    data: {
      applicationId,
      round: 1,
      status: 'ACCEPTED',
      startsAt,
      endsAt,
      timeZone: 'Europe/Berlin',
      acceptedAt,
      requestKey: key,
      requestHash: hash,
      createdAt,
    },
  });
  await tx.viewingAppointment.create({
    data: {
      viewingId: v.id,
      workflowId: w.id,
      proposalId: p.id,
      interestState: closed ? 'CLOSED' : 'NOT_REQUESTED',
      interestClosedAt: closed ? new Date(Date.now() - 120000) : null,
      cancelledBy: closed ? 'SYSTEM' : null,
      cancellationReason: closed ? 'APPLICATION_ENDED' : null,
      lateCancellation: closed ? false : null,
    },
  });
  await tx.viewingWorkflow.update({
    where: { id: w.id },
    data: { revision: 3, confirmedAppointmentId: closed ? null : v.id },
  });
  if (closed)
    await tx.applicationViewing.update({
      where: { id: v.id },
      data: { status: 'CANCELLED', cancelledAt: new Date(Date.now() - 120000) },
    });
  return { id: v.id, workflowId: w.id, proposalId: p.id, startsAt, endsAt };
}
module.exports = { endedAppointment };
