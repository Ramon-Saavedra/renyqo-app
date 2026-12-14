import { Injectable } from '@nestjs/common';
import { ConversationEventRouter } from './conversation-event-router.service';
import { ApplicationEventRouter } from './application-event-router.service';
import {
  isApplicationEvent,
  listingInvalidation,
  type RealtimeEvent,
} from './realtime-event';
import { PrismaService } from '../prisma/prisma.service';
import { ProviderRecipientResolver } from '../provider-delivery/provider-recipient-resolver';
import { providerApplicationIsVisible } from '../applications/application-process.policy';
import type { ProviderSocketScope } from './provider-realtime-scope.service';

export interface RealtimeRoute {
  userId: string;
  event: RealtimeEvent;
  providerScope?: ProviderSocketScope;
}

@Injectable()
export class RealtimeEventRouter {
  constructor(
    private readonly conversations: ConversationEventRouter,
    private readonly applications: ApplicationEventRouter,
    private readonly prisma: PrismaService,
    private readonly providers: ProviderRecipientResolver,
  ) {}
  async routes(event: RealtimeEvent): Promise<RealtimeRoute[]> {
    if (event.type === 'notifications.changed') {
      const user = await this.prisma.user.findFirst({
        where: {
          id: event.userId,
          status: 'ACTIVE',
          role: { in: ['PROVIDER', 'APPLICANT'] },
        },
        select: { id: true, role: true },
      });
      if (!user) return [];
      if (user.role === 'APPLICANT')
        return event.workspaceId ? [] : [{ userId: user.id, event }];
      if (!event.workspaceId || !event.membershipId) return [];
      const member = await this.providers.membership(
        this.prisma,
        user.id,
        event.workspaceId,
      );
      if (!member || member.membershipId !== event.membershipId) return [];
      return [
        {
          userId: user.id,
          event,
          providerScope: {
            workspaceId: member.workspaceId,
            membershipId: member.membershipId,
            membershipRevision: member.membershipRevision,
            ownershipRevision: member.ownershipRevision,
          },
        },
      ];
    }
    if (event.type === 'listing.applications.changed')
      throw new Error(
        'Listing hints can only be derived from authorized application routing',
      );
    const applicationEvent = isApplicationEvent(event);
    const applicantRoutes =
      event.type === 'conversation.member-review.changed'
        ? []
        : applicationEvent
          ? await this.applications.routes(event)
          : (await this.conversations.recipients(event)).map((userId) => ({
              userId,
              event,
            }));
    const members = await this.providers.resolve(
      this.prisma,
      {
        applicationId: event.applicationId,
        id: event.eventId,
        type: event.type,
        ...('conversationId' in event
          ? { conversationId: event.conversationId }
          : {}),
      },
      event.type === 'application.viewing.changed'
        ? 'viewing.read'
        : applicationEvent
          ? 'application.read'
          : 'conversation.read',
      !applicationEvent,
    );
    const providerRoutes: RealtimeRoute[] = [];
    for (const member of members) {
      if (applicationEvent && member.listingId !== event.payload.listingId)
        continue;
      if (
        event.type === 'conversation.member-review.changed' &&
        event.payload.membershipId !== member.membershipId
      )
        continue;
      const visible = providerApplicationIsVisible({
        status: member.applicationStatus,
        activeAt: member.activeAt,
      });
      const hint =
        applicationEvent && !visible
          ? listingInvalidation(event, event.payload.listingId)
          : event;
      const envelope: RealtimeEvent & {
        workspaceId: string;
        membershipId: string;
      } = {
        ...hint,
        workspaceId: member.workspaceId,
        membershipId: member.membershipId,
      };
      providerRoutes.push({
        userId: member.userId,
        providerScope: {
          workspaceId: member.workspaceId,
          membershipId: member.membershipId,
          membershipRevision: member.membershipRevision,
          ownershipRevision: member.ownershipRevision,
        },
        event: envelope,
      });
    }
    return [...applicantRoutes, ...providerRoutes];
  }
  async recipients(event: RealtimeEvent) {
    return (await this.routes(event)).map((r) => r.userId);
  }
}
