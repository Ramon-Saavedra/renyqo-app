import { describe, expect, it, jest } from '@jest/globals';
import type { Prisma } from '../generated/prisma/client';
import type { ProviderRecipientResolver } from '../provider-delivery/provider-recipient-resolver';
import { NotificationProducer } from './notification-producer.service';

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
    activity: () =>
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
        },
      ),
  };
}

describe('NotificationProducer team deduplication', () => {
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
