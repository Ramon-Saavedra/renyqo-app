import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { workspaceContext } from '../provider-authorization/domain/workspace-authority.policy';
import type { ProviderMembershipFacts } from '../provider-delivery/provider-delivery.policy';
import type { RealtimeIdentity } from './realtime-session.service';
import { withRealtimeDeadline } from './realtime-deadline';
import { isAuthorityId } from '../provider-authorization/domain/authority-reference';

export interface ProviderSocketScope {
  workspaceId: string;
  membershipId: string;
  membershipRevision: number;
  ownershipRevision: number;
}
type Facts = ProviderMembershipFacts;
const key = (v: { userId: string; workspaceId: string }) =>
  `${v.userId}:${v.workspaceId}`;

export function providerScopeKey(identity: RealtimeIdentity): string {
  const s = identity.providerScope;
  return `${identity.sessionId}:${s?.workspaceId}:${s?.membershipId}:${s?.membershipRevision}:${s?.ownershipRevision}`;
}

@Injectable()
export class ProviderRealtimeScopeService {
  constructor(private readonly prisma: PrismaService) {}

  private async facts(
    bindings: readonly { userId: string; workspaceId: string }[],
  ): Promise<Map<string, Facts>> {
    return withRealtimeDeadline((signal) => this.load(bindings, signal));
  }

  private async load(
    bindings: readonly { userId: string; workspaceId: string }[],
    signal: AbortSignal,
  ): Promise<Map<string, Facts>> {
    const distinct = [...new Map(bindings.map((b) => [key(b), b])).values()];
    const rows = new Map<string, Facts>();
    for (let offset = 0; offset < distinct.length; offset += 200) {
      if (signal.aborted) throw new Error('Socket scope lookup cancelled');
      const batch = distinct.slice(offset, offset + 200);
      const found = await this.prisma.$queryRaw<Facts[]>`
        SELECT * FROM resolve_provider_socket_memberships(${JSON.stringify(batch)}::jsonb)`;
      for (const row of found) rows.set(key(row), row);
    }
    return rows;
  }

  private observe(identity: RealtimeIdentity, row: Facts) {
    if (!identity.authVersion) throw new Error('Current session required');
    return workspaceContext(
      {
        mode: 'SESSION_BOUND',
        userId: identity.userId,
        sessionId: identity.sessionId,
        authVersion: identity.authVersion,
      },
      {
        workspaceId: row.workspaceId,
        action: 'realtime.connect',
        resourceIds: [],
        purpose: 'HISTORY',
        expectedMembershipId: identity.providerScope?.membershipId,
        expectedMembershipRevision: identity.providerScope?.membershipRevision,
        expectedOwnershipRevision:
          identity.providerScope?.ownershipRevision ?? row.ownershipRevision,
      },
      {
        id: row.membershipId,
        userId: row.userId,
        workspaceId: row.workspaceId,
        role: row.role,
        status: row.status,
        revision: row.membershipRevision,
        workspace: {
          lifecycleStatus: row.lifecycle,
          ownershipRevision: row.ownershipRevision,
        },
      },
    );
  }

  async bind(identity: RealtimeIdentity, selection: unknown): Promise<void> {
    if (!isAuthorityId(selection))
      throw new Error('Explicit workspace selection required');
    const workspaceId = selection.toLowerCase();
    const row = (
      await this.facts([{ userId: identity.userId, workspaceId }])
    ).get(key({ userId: identity.userId, workspaceId }));
    if (!row) throw new Error('Workspace unavailable');
    const ctx = this.observe(identity, row);
    identity.providerScope = {
      workspaceId,
      membershipId: ctx.membershipId,
      membershipRevision: ctx.membershipRevision,
      ownershipRevision: row.ownershipRevision,
    };
  }

  async valid(identities: readonly RealtimeIdentity[]): Promise<Set<string>> {
    const candidates = identities.filter((i) => i.providerScope);
    const facts = await this.facts(
      candidates.map((i) => ({
        userId: i.userId,
        workspaceId: i.providerScope!.workspaceId,
      })),
    );
    const valid = new Set<string>();
    for (const identity of candidates) {
      const scope = identity.providerScope!;
      const row = facts.get(key({ ...scope, userId: identity.userId }));
      if (!row) continue;
      try {
        this.observe(identity, row);
        valid.add(providerScopeKey(identity));
      } catch {
        // A connected socket is not continuing membership authority.
      }
    }
    return valid;
  }
}
