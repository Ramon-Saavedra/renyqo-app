import { describe, expect, it, jest } from '@jest/globals';
import type { Prisma } from '../generated/prisma/client';
import type { ProviderRecipientResolver } from '../provider-delivery/provider-recipient-resolver';
import { NotificationProducer } from './notification-producer.service';
import type { AppendApplicationActivityInput } from '../applications/application-activity.service';

function fixture(memberIds: string[]) {
  const resolve = jest
    .fn<ProviderRecipientResolver['resolve']>()
    .mockResolvedValue(
      memberIds.map((userId) => ({
        userId,
        workspaceId: 'workspace',
        membershipId: `member-${userId}`,
      })) as Awaited<ReturnType<ProviderRecipientResolver['resolve']>>,
    );
  const tx = {
    application: {
      findUniqueOrThrow: jest.fn().mockResolvedValue({
        id: 'application',
        listingId: 'listing',
        applicantId: 'applicant',
      } as never),
    },
    user: {
      findUniqueOrThrow: jest.fn().mockResolvedValue({
        role: 'APPLICANT',
        status: 'ACTIVE',
      } as never),
    },
    viewingWorkflow: { findUnique: jest.fn().mockResolvedValue(null as never) },
    notification: {
      findMany: jest
        .fn()
        .mockResolvedValue([{ recipientId: 'first' }] as never),
      upsert: jest.fn().mockResolvedValue({} as never),
    },
  };
  return {
    tx,
    resolve,
    activity: (input: Partial<AppendApplicationActivityInput> = {}) =>
      new NotificationProducer({
        resolve,
      } as unknown as ProviderRecipientResolver).activity(
        tx as unknown as Prisma.TransactionClient,
        'activity',
        {
          applicationId: 'application',
          type: 'VIEWING_CONSIDERATION_CHANGED',
          actorType: 'PROVIDER',
          actorUserId: 'actor',
          visibility: 'PROVIDER',
          metadata: {
            appointmentId: 'appointment',
            providerConsideration: 'CONTINUE_CONSIDERING',
          },
          ...input,
        },
      ),
  };
}

describe('NotificationProducer team deduplication', () => {
  it('uses the canonical resolver recipients without a tenant-directory read for system promotion', async () => {
    const f = fixture(['owner', 'agent']);
    await f.activity({
      type: 'APPLICATION_PROMOTED_TO_ACTIVE',
      actorType: 'SYSTEM',
      visibility: 'BOTH',
      metadata: {},
    });
    expect(f.resolve.mock.calls[0]?.[0]).toBe(f.tx);
    expect(f.tx.notification.upsert.mock.calls.map(([args]) => args)).toEqual([
      expect.objectContaining({
        create: expect.objectContaining({
          recipientId: 'applicant',
          recipientSide: 'APPLICANT',
          workspaceId: undefined,
          recipientMembershipId: undefined,
        }),
      }),
      ...['owner', 'agent'].map((id) =>
        expect.objectContaining({
          create: expect.objectContaining({
            recipientId: id,
            recipientSide: 'PROVIDER',
            workspaceId: 'workspace',
            recipientMembershipId: `member-${id}`,
          }),
        }),
      ),
    ]);
  });
  it('does not fan out Applicant-only activities or notify the Applicant actor', async () => {
    const f = fixture(['owner']);
    await f.activity({
      type: 'APPLICATION_REJECTED',
      actorType: 'APPLICANT',
      actorUserId: 'applicant',
      visibility: 'APPLICANT',
    });
    expect(f.resolve).not.toHaveBeenCalled();
    expect(f.tx.notification.upsert).not.toHaveBeenCalled();
  });
  it('batches existing consideration notifications and preserves individual actor exclusion', async () => {
    const f = fixture(['actor', 'first', 'second', 'third']);
    await f.activity();
    expect(f.tx.notification.findMany).toHaveBeenCalledTimes(1);
    expect(f.tx.notification.findMany).toHaveBeenCalledWith({
      where: {
        applicationId: 'application',
        recipientId: { in: ['first', 'second', 'third'] },
        type: 'VIEWING_CONSIDERATION_CHANGED',
        appointmentId: 'appointment',
      },
      select: { recipientId: true },
    });
    expect(f.tx.notification.upsert).toHaveBeenCalledTimes(2);
    expect(f.tx.notification.upsert.mock.calls.map(([args]) => args)).toEqual([
      expect.objectContaining({
        create: expect.objectContaining({ recipientId: 'second' }),
      }),
      expect.objectContaining({
        create: expect.objectContaining({ recipientId: 'third' }),
      }),
    ]);
  });

  it('does not read workflow or notification data when there are no eligible colleagues', async () => {
    const f = fixture(['actor']);
    await f.activity();
    expect(f.tx.viewingWorkflow.findUnique).not.toHaveBeenCalled();
    expect(f.tx.notification.findMany).not.toHaveBeenCalled();
    expect(f.tx.notification.upsert).not.toHaveBeenCalled();
  });
});
