import { Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client';
import type { ProviderOperation } from '../provider-authorization/operations/provider-operation';
import {
  eligibleProviderRecipient,
  type ProviderRecipient,
  type ProviderMembershipFacts,
} from './provider-delivery.policy';

export interface ProviderDeliverySource {
  applicationId: string;
  id: string;
  type: string;
  conversationId?: string;
}

@Injectable()
export class ProviderRecipientResolver {
  async membership(
    tx: Prisma.TransactionClient,
    userId: string,
    workspaceId: string,
  ) {
    const rows = await tx.$queryRaw<ProviderMembershipFacts[]>`
      SELECT * FROM resolve_provider_socket_memberships(${JSON.stringify([{ userId, workspaceId }])}::jsonb)`;
    return rows.find(
      (r) =>
        r.userId === userId &&
        r.workspaceId === workspaceId &&
        r.status === 'ACTIVE',
    );
  }
  // The SQL boundary accepts an exact persisted outbox/activity source, not a
  // workspace directory selector. No history, names or message bodies are read.
  async resolve(
    tx: Prisma.TransactionClient,
    source: ProviderDeliverySource,
    operation: ProviderOperation,
    requireApplication = true,
  ): Promise<ProviderRecipient[]> {
    const rows = await tx.$queryRaw<ProviderRecipient[]>`
      SELECT * FROM resolve_provider_delivery(${source.applicationId}::uuid,${source.id}::uuid,
        ${source.type},${source.conversationId ?? null}::uuid)`;
    return rows.filter((row) =>
      eligibleProviderRecipient(row, operation, requireApplication),
    );
  }
}
