import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OutboxWriter } from '../outbox/outbox-writer.service';
import type { Prisma, Notification } from '../generated/prisma/client';
import { visibleNotifications } from './notification.policy';
import type { NotificationQueryDto } from './notification.dto';
import {
  notificationCategory,
  notificationTypesForCategory,
} from './notification-category';
import { ProviderNotificationScope } from './provider-notification-scope';
import type { ProviderActor } from '../provider-authorization/provider-listing-access';
import type { AuthorizationContext } from '../provider-authorization/domain/authorization.types';

@Injectable()
export class NotificationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxWriter,
    private readonly scopes: ProviderNotificationScope,
  ) {}
  private transaction<T>(
    actor: ProviderActor | undefined,
    write: boolean,
    produce: (
      tx: Prisma.TransactionClient,
      context?: AuthorizationContext,
    ) => Promise<T>,
  ): Promise<T> {
    return actor
      ? this.scopes.run(actor, write, produce)
      : this.prisma.$transaction(
          produce,
          write ? {} : { isolationLevel: 'RepeatableRead' },
        );
  }
  async list(
    userId: string,
    query: NotificationQueryDto,
    actor?: ProviderActor,
  ) {
    if (!!query.beforeId !== !!query.beforeCreatedAt)
      throw new BadRequestException('Both cursor fields are required');
    const result = await this.transaction(actor, false, async (tx, context) => {
      const asOf = new Date();
      const visible = visibleNotifications(userId, asOf, context);
      const cursor =
        query.beforeCreatedAt && query.beforeId
          ? {
              OR: [
                { createdAt: { lt: new Date(query.beforeCreatedAt) } },
                {
                  createdAt: new Date(query.beforeCreatedAt),
                  id: { lt: query.beforeId },
                },
              ],
            }
          : {};
      const rows = await tx.notification.findMany({
        where: {
          AND: [
            visible,
            cursor,
            ...(query.category
              ? [
                  {
                    type: {
                      in: notificationTypesForCategory(query.category),
                    },
                  },
                ]
              : []),
          ],
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: query.limit + 1,
      });
      const page = rows.slice(0, query.limit),
        last = page.at(-1);
      return {
        schemaVersion: 1,
        asOf,
        items: page.map(dto),
        unreadCount: await tx.notification.count({
          where: { AND: [visible, { readAt: null }] },
        }),
        nextRevalidateAt: (
          await tx.notification.aggregate({
            where: visible,
            _min: { expiresAt: true },
          })
        )._min.expiresAt,
        nextCursor:
          rows.length > query.limit && last
            ? { beforeCreatedAt: last.createdAt, beforeId: last.id }
            : null,
      };
    });
    if (actor)
      await this.scopes.assertResultScope(
        actor,
        result.items.map((row) => row.target),
      );
    return result;
  }
  unread(userId: string, actor?: ProviderActor) {
    return this.transaction(actor, false, async (tx, context) => {
      const asOf = new Date(),
        visible = visibleNotifications(userId, asOf, context);
      return {
        asOf,
        unreadCount: await tx.notification.count({
          where: { AND: [visible, { readAt: null }] },
        }),
        nextRevalidateAt: (
          await tx.notification.aggregate({
            where: visible,
            _min: { expiresAt: true },
          })
        )._min.expiresAt,
      };
    });
  }
  markRead(userId: string, notificationId: string, actor?: ProviderActor) {
    return this.transaction(actor, true, async (tx, context) => {
      const now = new Date(),
        visible = visibleNotifications(userId, now, context);
      const row = await tx.notification.findFirst({
        where: { AND: [visible, { id: notificationId }] },
      });
      if (!row) throw new NotFoundException('Notification not found');
      const result = await tx.notification.updateMany({
        where: { AND: [visible, { id: notificationId, readAt: null }] },
        data: { readAt: now },
      });
      if (result.count) await this.changed(tx, userId, now, context);
      const current = await tx.notification.findFirst({
        where: { AND: [visible, { id: notificationId }] },
        select: { id: true, readAt: true },
      });
      if (!current) throw new NotFoundException('Notification not found');
      return { id: current.id, readAt: current.readAt };
    });
  }
  markAllRead(userId: string, throughCreatedAt: Date, actor?: ProviderActor) {
    if (
      !Number.isFinite(throughCreatedAt.getTime()) ||
      throughCreatedAt > new Date()
    )
      throw new BadRequestException('Read snapshot cannot be in the future');
    return this.transaction(actor, true, async (tx, context) => {
      const now = new Date();
      const result = await tx.notification.updateMany({
        where: {
          AND: [
            visibleNotifications(userId, now, context),
            { readAt: null, createdAt: { lte: throughCreatedAt } },
          ],
        },
        data: { readAt: now },
      });
      if (result.count) await this.changed(tx, userId, now, context);
      return { markedCount: result.count };
    });
  }
  private changed(
    tx: Prisma.TransactionClient,
    userId: string,
    now: Date,
    context?: AuthorizationContext,
  ) {
    return this.outbox.append(tx, {
      type: 'notifications.changed',
      applicationId: null,
      conversationId: null,
      userId,
      occurredAt: now,
      payload: context
        ? {
            workspaceId: context.workspaceId,
            membershipId: context.membershipId,
          }
        : {},
    });
  }
}
function dto(row: Notification) {
  return {
    ...(row.recipientSide === 'PROVIDER'
      ? {
          workspaceId: row.workspaceId,
          membershipId: row.recipientMembershipId,
        }
      : {}),
    id: row.id,
    type: row.type,
    category: notificationCategory(row.type),
    schemaVersion: 1,
    occurredAt: row.occurredAt,
    createdAt: row.createdAt,
    readAt: row.readAt,
    expiresAt: row.expiresAt,
    target: {
      applicationId: row.applicationId,
      listingId: row.listingId,
      workflowId: row.workflowId,
      proposalId: row.proposalId,
      appointmentId: row.appointmentId,
      section: row.section,
      activityId: row.sourceActivityId,
      action: 'OPEN_HISTORY' as const,
    },
  };
}
