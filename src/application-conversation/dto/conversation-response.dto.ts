import {
  CompactConversationSummaryDto,
  type ConversationCapabilities,
} from './compact-conversation-summary.dto';
import type { ApplicationMessage } from '../../generated/prisma/client';
import { ConversationSide } from '../../generated/prisma/enums';
import {
  historicalMemberActor,
  type HistoricalMemberActor,
} from '../../member-presentation/actor-snapshot.contract';

type MessageProjection = Pick<
  ApplicationMessage,
  'id' | 'sequence' | 'senderType' | 'body' | 'createdAt' | 'readAt'
> & {
  senderSnapshot?: unknown;
  conversationId?: string;
};

export class ApplicationMessageResponseDto {
  readonly id: string;
  readonly sequence: number;
  readonly senderType: ConversationSide;
  readonly body: string;
  readonly createdAt: Date;
  readonly readAt: Date | null;
  declare readonly sender?: HistoricalMemberActor;

  constructor(
    message: MessageProjection,
    side: ConversationSide = ConversationSide.APPLICANT,
  ) {
    this.id = message.id;
    this.sequence = message.sequence;
    this.senderType = message.senderType;
    this.body = message.body;
    this.createdAt = message.createdAt;
    this.readAt = message.readAt;
    if (
      side === ConversationSide.PROVIDER &&
      message.senderType === ConversationSide.PROVIDER
    )
      this.sender = historicalMemberActor(message.senderSnapshot);
  }
}

export class ConversationSummaryResponseDto extends CompactConversationSummaryDto {
  constructor(
    readonly applicationId: string,
    readonly conversationId: string | null,
    readonly openedAt: Date | null,
    hasMessages: boolean,
    capabilities: ConversationCapabilities,
    readonly unreadCount: number,
    readonly lastMessage: ApplicationMessageResponseDto | null,
  ) {
    super(hasMessages, capabilities);
  }
}

export class ConversationDetailResponseDto extends ConversationSummaryResponseDto {
  readonly messages: ApplicationMessageResponseDto[];
  readonly hasMore: boolean;
  readonly nextAfterSequence: number | null;

  constructor(
    summary: ConversationSummaryResponseDto,
    messages: ApplicationMessageResponseDto[],
    hasMore: boolean,
  ) {
    super(
      summary.applicationId,
      summary.conversationId,
      summary.openedAt,
      summary.hasMessages,
      summary,
      summary.unreadCount,
      summary.lastMessage,
    );
    this.messages = messages;
    this.hasMore = hasMore;
    this.nextAfterSequence = hasMore
      ? (messages.at(-1)?.sequence ?? null)
      : null;
  }
}

export class MarkConversationReadResponseDto {
  constructor(readonly markedCount: number) {}
}
