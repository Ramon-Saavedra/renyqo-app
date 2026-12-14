import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import type { ConversationRealtimeEvent } from './realtime-event';

@Injectable()
export class ConversationEventRouter {
  constructor(private readonly prisma: PrismaService) {}

  async recipients(event: ConversationRealtimeEvent): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ user_id: string }[]>`
      SELECT * FROM resolve_conversation_delivery(${event.eventId}::uuid,
        ${event.applicationId}::uuid,${event.conversationId}::uuid,${event.type})`;
    // Applicant boundary remains independent; Provider routes are added centrally.
    return rows.map((row) => row.user_id);
  }
}
