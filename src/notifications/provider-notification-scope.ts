import { Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client';
import {
  ProviderListingAccess,
  type ProviderActor,
} from '../provider-authorization/provider-listing-access';
import { ProtectedWorkspaceTransactions } from '../provider-authorization/protected-workspace-transactions';
import type { AuthorizationContext } from '../provider-authorization/domain/authorization.types';
import { assertProviderApplicationResultScope } from '../provider-authorization/application-result-scope';

@Injectable()
export class ProviderNotificationScope {
  constructor(
    private readonly reads: ProviderListingAccess,
    private readonly writes: ProtectedWorkspaceTransactions,
  ) {}
  assertResultScope(
    actor: ProviderActor,
    references: readonly { applicationId: string; listingId: string }[],
  ) {
    return assertProviderApplicationResultScope(
      this.reads,
      actor,
      references,
      [],
      'applications.read',
    );
  }
  run<T>(
    actor: ProviderActor,
    write: boolean,
    produce: (
      tx: Prisma.TransactionClient,
      context?: AuthorizationContext,
    ) => Promise<T>,
  ): Promise<T> {
    if (!write)
      return this.reads.read(actor, 'applications.read', undefined, produce);
    return this.writes.run(
      actor.authority,
      {
        workspaceId: actor.workspaceId,
        action: 'applications.read',
        providerOperation: 'applications.read',
        purpose: 'HISTORY',
        resourceIds: [],
      },
      { kind: 'BUSINESS' },
      async () => {},
      (tx, context) => produce(tx, context),
    );
  }
}
