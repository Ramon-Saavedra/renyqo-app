import {
  ApplicationListingAccess,
  actorUserId as actorIdentity,
  type ApplicationActor,
} from '../listings/application-listing-access';
import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client';
import {
  ApplicationActivityActorType,
  ApplicationActivityType,
  ApplicationActivityVisibility,
  ConversationSide,
} from '../generated/prisma/enums';
import { ApplicationActivityService } from '../applications/application-activity.service';
import { PrismaService } from '../prisma/prisma.service';
import { ConversationOutboxProducer } from '../outbox/conversation-outbox.producer';
import { ApplicationMessageService } from './application-message.service';
import { conversationCapabilities } from './application-conversation.policy';
import {
  ApplicationConversationAccessService,
  type ConversationApplication,
} from './application-conversation-access.service';
import { ConversationQueryDto } from './dto/conversation-query.dto';
import {
  ApplicationMessageResponseDto,
  ConversationDetailResponseDto,
  ConversationSummaryResponseDto,
  MarkConversationReadResponseDto,
} from './dto/conversation-response.dto';

@Injectable()
export class ApplicationConversationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly listingBoundary: ApplicationListingAccess,
    private readonly messages: ApplicationMessageService,
    private readonly activity: ApplicationActivityService,
    private readonly access: ApplicationConversationAccessService,
    private readonly outbox: ConversationOutboxProducer,
  ) {}

  summary(
    applicationId: string,
    actor: ApplicationActor,
    side: ConversationSide,
  ): Promise<ConversationSummaryResponseDto> {
    const userId = actorIdentity(actor);
    return this.listingBoundary.read(
      actor,
      side === ConversationSide.PROVIDER ? 'provider' : 'applicant',
      applicationId,
      async (tx) => {
        await this.access.authorize(tx, applicationId, userId, side);
      },
      async (tx, _listingId, context) => {
        const application = await this.access.authorize(
          tx,
          applicationId,
          userId,
          side,
        );
        return this.toSummary(
          tx,
          application,
          side,
          side === ConversationSide.PROVIDER
            ? context?.membershipId
            : undefined,
        );
      },
      'conversation.read',
    );
  }

  detail(
    applicationId: string,
    actor: ApplicationActor,
    side: ConversationSide,
    query: ConversationQueryDto,
  ): Promise<ConversationDetailResponseDto> {
    const userId = actorIdentity(actor);
    return this.listingBoundary.read(
      actor,
      side === ConversationSide.PROVIDER ? 'provider' : 'applicant',
      applicationId,
      async (tx) => {
        await this.access.authorize(tx, applicationId, userId, side);
      },
      async (tx, _listingId, context) => {
        const application = await this.access.authorize(
          tx,
          applicationId,
          userId,
          side,
        );
        const summary = await this.toSummary(
          tx,
          application,
          side,
          side === ConversationSide.PROVIDER
            ? context?.membershipId
            : undefined,
        );
        const page = application.conversation
          ? await this.messages.readPage(
              tx,
              application.conversation.id,
              query,
              side,
            )
          : { messages: [], hasMore: false };
        return new ConversationDetailResponseDto(
          summary,
          page.messages,
          page.hasMore,
        );
      },
      'conversation.read',
    );
  }

  send(
    applicationId: string,
    actor: ApplicationActor,
    side: ConversationSide,
    body: string,
  ): Promise<ApplicationMessageResponseDto> {
    const userId = actorIdentity(actor);
    return this.listingBoundary.mutate(
      actor,
      side === ConversationSide.PROVIDER ? 'provider' : 'applicant',
      applicationId,
      async (tx) => {
        await this.access.authorize(tx, applicationId, userId, side);
      },
      async (tx, _listingId, context) => {
        const application = await this.access.lockAndAuthorize(
          tx,
          applicationId,
          userId,
          side,
        );
        const summary = await this.toSummary(
          tx,
          application,
          side,
          side === ConversationSide.PROVIDER
            ? context?.membershipId
            : undefined,
        );
        if (!summary.canCurrentUserSend) {
          throw new ConflictException(
            'The conversation does not allow this side to send now',
          );
        }
        const validatedBody = this.messages.validateBody(body);
        let conversationId = application.conversation?.id;
        if (!conversationId) {
          const conversation = await tx.applicationConversation.create({
            data: { applicationId },
          });
          conversationId = conversation.id;
          await this.activity.appendWithinTransaction(tx, {
            applicationId,
            type: ApplicationActivityType.CONVERSATION_OPENED,
            actorUserId: userId,
            actorType: ApplicationActivityActorType.PROVIDER,
            visibility: ApplicationActivityVisibility.BOTH,
            occurredAt: conversation.openedAt,
          });
        }
        const message = await this.messages.appendWithinTransaction(
          tx,
          conversationId,
          side,
          (summary.lastMessage?.sequence ?? 0) + 1,
          validatedBody,
          side === ConversationSide.PROVIDER
            ? context?.membershipId
            : undefined,
        );
        await this.activity.appendWithinTransaction(tx, {
          applicationId,
          type: ApplicationActivityType.MESSAGE_SENT,
          actorUserId: userId,
          actorType:
            side === ConversationSide.PROVIDER
              ? ApplicationActivityActorType.PROVIDER
              : ApplicationActivityActorType.APPLICANT,
          visibility: ApplicationActivityVisibility.BOTH,
          occurredAt: message.createdAt,
        });
        await this.outbox.messageCreated(tx, {
          applicationId,
          conversationId,
          occurredAt: message.createdAt,
          messageId: message.id,
          messageSequence: message.sequence,
        });
        return this.messages.toDto(message, side);
      },
      'conversation.send',
    );
  }

  markRead(
    applicationId: string,
    actor: ApplicationActor,
    side: ConversationSide,
    throughSequence: number,
  ): Promise<MarkConversationReadResponseDto> {
    const userId = actorIdentity(actor);
    return this.listingBoundary.mutate(
      actor,
      side === ConversationSide.PROVIDER ? 'provider' : 'applicant',
      applicationId,
      async (tx) => {
        await this.access.authorize(tx, applicationId, userId, side);
      },
      async (tx, _listingId, context) => {
        const application = await this.access.lockAndAuthorize(
          tx,
          applicationId,
          userId,
          side,
        );
        if (!application.conversation) {
          return new MarkConversationReadResponseDto(
            0,
            side === ConversationSide.PROVIDER
              ? { throughSequence: null, acknowledgedCount: 0 }
              : undefined,
          );
        }
        const snapshot = await this.messages.snapshot(
          tx,
          application.conversation.id,
          side,
        );
        if (throughSequence > (snapshot.lastMessage?.sequence ?? 0)) {
          throw new BadRequestException(
            'throughSequence exceeds the last message',
          );
        }
        if (side === ConversationSide.PROVIDER) {
          if (!context?.membershipId) {
            throw new ConflictException('Provider membership is required');
          }
          const acknowledged =
            await this.messages.markProviderReadWithinTransaction(
              tx,
              application.conversation.id,
              context.membershipId,
              throughSequence,
            );
          if (acknowledged.markedCount > 0) {
            await this.outbox.readAdvanced(tx, {
              applicationId,
              conversationId: application.conversation.id,
              occurredAt: new Date(),
              readerSide: side,
              throughSequence,
              markedCount: acknowledged.markedCount,
            });
          }
          if (acknowledged.personalProgressed)
            await this.outbox.memberReviewChanged(tx, {
              applicationId,
              conversationId: application.conversation.id,
              membershipId: context.membershipId,
              throughSequence: acknowledged.personalThroughSequence,
            });
          return new MarkConversationReadResponseDto(acknowledged.markedCount, {
            throughSequence: acknowledged.personalThroughSequence,
            acknowledgedCount: acknowledged.personalAcknowledgedCount,
          });
        }
        const count = await this.messages.markReadWithinTransaction(
          tx,
          application.conversation.id,
          side,
          throughSequence,
        );
        if (count > 0) {
          await this.outbox.readAdvanced(tx, {
            applicationId,
            conversationId: application.conversation.id,
            occurredAt: new Date(),
            readerSide: side,
            throughSequence,
            markedCount: count,
          });
        }
        return new MarkConversationReadResponseDto(count);
      },
      'conversation.mark-read',
    );
  }

  private async toSummary(
    tx: Prisma.TransactionClient,
    application: ConversationApplication,
    side: ConversationSide,
    membershipId?: string,
  ): Promise<ConversationSummaryResponseDto> {
    if (side === ConversationSide.PROVIDER && !membershipId) {
      throw new ConflictException('Provider membership is required');
    }
    const snapshot = application.conversation
      ? await this.messages.snapshot(
          tx,
          application.conversation.id,
          side,
          membershipId,
        )
      : {
          lastMessage: null,
          unreadCount: 0,
          pendingPersonalReviewCount: 0,
          personalThroughSequence: null,
        };
    const capabilities = conversationCapabilities(
      application,
      application.conversation?.applicantRepliesEnabled ?? false,
      side,
    );
    return new ConversationSummaryResponseDto(
      application.id,
      application.conversation?.id ?? null,
      application.conversation?.openedAt ?? null,
      snapshot.lastMessage !== null,
      capabilities,
      snapshot.unreadCount,
      snapshot.lastMessage
        ? this.messages.toDto(snapshot.lastMessage, side)
        : null,
      side === ConversationSide.PROVIDER
        ? {
            pendingPersonalReviewCount:
              snapshot.pendingPersonalReviewCount ?? 0,
            personalThroughSequence: snapshot.personalThroughSequence ?? null,
          }
        : undefined,
    );
  }
}
