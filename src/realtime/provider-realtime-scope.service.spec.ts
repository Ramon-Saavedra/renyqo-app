import { randomUUID } from 'node:crypto';
import {
  ProviderRealtimeScopeService,
  providerScopeKey,
} from './provider-realtime-scope.service';
import type { RealtimeIdentity } from './realtime-session.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { ProviderMembershipFacts } from '../provider-delivery/provider-delivery.policy';

const row: ProviderMembershipFacts = {
  userId: randomUUID(),
  workspaceId: randomUUID(),
  membershipId: randomUUID(),
  role: 'AGENT',
  status: 'ACTIVE',
  membershipRevision: 1,
  ownershipRevision: 1,
  lifecycle: 'ACTIVE',
};
const identity = (): RealtimeIdentity => ({
  userId: row.userId,
  sessionId: randomUUID(),
  role: 'PROVIDER',
  authVersion: 1,
});
describe('Provider socket scope and bounded revalidation', () => {
  const query = jest.fn();
  const service = new ProviderRealtimeScopeService({
    $queryRaw: query,
  } as unknown as PrismaService);
  beforeEach(() => {
    query.mockReset();
    query.mockResolvedValue([row]);
  });
  it('binds only canonical facts and rejects absent, foreign or suspended selections', async () => {
    const actor = identity();
    await service.bind(actor, row.workspaceId);
    expect(actor.providerScope).toEqual({
      workspaceId: row.workspaceId,
      membershipId: row.membershipId,
      membershipRevision: 1,
      ownershipRevision: 1,
    });
    await expect(service.bind(identity(), undefined)).rejects.toThrow();
    await expect(service.bind(identity(), randomUUID())).rejects.toThrow();
    query.mockResolvedValue([{ ...row, status: 'SUSPENDED' }]);
    await expect(service.bind(identity(), row.workspaceId)).rejects.toThrow();
  });
  it('does not let a new connection legitimize an old revision on the same session', async () => {
    const old = identity();
    await service.bind(old, row.workspaceId);
    const fresh = {
      ...old,
      providerScope: { ...old.providerScope!, membershipRevision: 2 },
    };
    query.mockResolvedValue([{ ...row, membershipRevision: 2 }]);
    const valid = await service.valid([old, fresh]);
    expect(valid.has(providerScopeKey(old))).toBe(false);
    expect(valid.has(providerScopeKey(fresh))).toBe(true);
  });
  it('deduplicates devices and batches selected membership reads at 200', async () => {
    const actors = Array.from({ length: 450 }, () => ({
      ...identity(),
      userId: randomUUID(),
      providerScope: {
        workspaceId: row.workspaceId,
        membershipId: randomUUID(),
        membershipRevision: 1,
        ownershipRevision: 1,
      },
    }));
    query.mockResolvedValue([]);
    await service.valid([...actors, ...actors]);
    expect(query).toHaveBeenCalledTimes(3);
  });
  it('does no Provider membership lookup for Applicant sockets', async () => {
    await service.valid([{ ...identity(), role: 'APPLICANT' }]);
    expect(query).not.toHaveBeenCalled();
  });
});
