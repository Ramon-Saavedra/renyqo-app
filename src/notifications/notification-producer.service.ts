import { Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client';
import type { AppendApplicationActivityInput } from '../applications/application-activity.service';
import { notifiableActivity } from './notification.policy';
import { ProviderRecipientResolver } from '../provider-delivery/provider-recipient-resolver';

@Injectable()
export class NotificationProducer {
  constructor(private readonly providers: ProviderRecipientResolver) {}
  async activity(
    tx: Prisma.TransactionClient,
    sourceActivityId: string,
    input: AppendApplicationActivityInput,
  ) {
    if (!notifiableActivity(input)) return;
    const app = await tx.application.findUniqueOrThrow({
      where: { id: input.applicationId },
      select: {
        id: true,
        listingId: true,
        applicantId: true,
      },
    });
    // Keep relation reads sequential on the caller's single pg transaction connection.
    const recipients: {
      id: string;
      side: 'APPLICANT' | 'PROVIDER';
      workspaceId?: string;
      membershipId?: string;
    }[] = [];
    if (input.visibility !== 'PROVIDER' && input.actorType !== 'APPLICANT') {
      const user = await tx.user.findUniqueOrThrow({
        where: { id: app.applicantId },
        select: { role: true, status: true },
      });
      if (user.role === 'APPLICANT' && user.status === 'ACTIVE')
        recipients.push({ id: app.applicantId, side: 'APPLICANT' });
    }
    if (input.visibility !== 'APPLICANT') {
      const members = await this.providers.resolve(
        tx,
        { applicationId: app.id, id: sourceActivityId, type: 'activity' },
        input.type.startsWith('VIEWING_') ? 'viewing.read' : 'application.read',
      );
      for (const member of members) {
        // The persisted-source resolver supplies canonical identities across the
        // approved profile revalidation boundary. An ordinary membership read
        // here is tenant-scoped and would silently drop these recipients.
        if (member.userId === input.actorUserId) continue;
        recipients.push({
          id: member.userId,
          side: 'PROVIDER',
          workspaceId: member.workspaceId,
          membershipId: member.membershipId,
        });
      }
    }
    if (recipients.length === 0) return;
    const m = input.metadata;
    const notified = new Set(
      input.type === 'VIEWING_CONSIDERATION_CHANGED' && m?.appointmentId
        ? (
            await tx.notification.findMany({
              where: {
                applicationId: app.id,
                recipientId: {
                  in: recipients.map((recipient) => recipient.id),
                },
                type: input.type,
                appointmentId: m.appointmentId,
              },
              select: { recipientId: true },
            })
          ).map((row) => row.recipientId)
        : [],
    );
    const workflowId =
      m?.workflowId ??
      (
        await tx.viewingWorkflow.findUnique({
          where: { applicationId: app.id },
          select: { id: true },
        })
      )?.id;
    for (const recipient of recipients) {
      if (notified.has(recipient.id)) continue;
      await tx.notification.upsert({
        where: {
          sourceActivityId_recipientId: {
            sourceActivityId,
            recipientId: recipient.id,
          },
        },
        create: {
          recipientId: recipient.id,
          recipientSide: recipient.side,
          workspaceId: recipient.workspaceId,
          recipientMembershipId: recipient.membershipId,
          sourceActivityId,
          applicationId: app.id,
          listingId: app.listingId,
          type: input.type,
          workflowId,
          proposalId: m?.proposalId,
          appointmentId:
            m?.appointmentId ??
            ([
              'VIEWING_ACCEPTED',
              'VIEWING_CANCELLED',
              'VIEWING_COMPLETED',
              'VIEWING_NO_SHOW',
              'VIEWING_OUTCOME_CORRECTED',
              'VIEWING_INTEREST_CONFIRMED',
            ].includes(input.type)
              ? m?.viewingId
              : undefined),
          section: input.type.startsWith('VIEWING_')
            ? 'VIEWING'
            : 'APPLICATION',
          occurredAt: input.occurredAt ?? new Date(),
        },
        update: {},
      });
    }
    // Creation already shares the application viewing/lifecycle invalidation.
    // Socket dispatch never controls this persistence.
  }
}
