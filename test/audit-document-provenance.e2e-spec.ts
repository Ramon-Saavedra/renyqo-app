import { randomUUID } from 'node:crypto';
import { AuditDocumentFixture } from './audit-document.fixture';
import { installTenantContext } from '../src/provider-tenancy/tenant-context';

jest.setTimeout(60000);
describe('Slice 5 source attribution and provider-hidden Audit references', () => {
  const f = new AuditDocumentFixture();
  beforeAll(() => f.start());
  afterAll(() => f.stop());
  beforeEach(() => f.mockStorage());
  afterEach(() => jest.restoreAllMocks());
  it('rejects a real canonical verification decision attributed to another member', async () => {
    const e = await f.evidence(),
      w = f.workspaces[0],
      agent = w.agents[0];
    await f.login(agent.userId);
    const grant = await f.db.prisma.sessionAuthGrant.findFirstOrThrow({
      where: { userId: agent.userId },
    });
    const application = await f.db.prisma.application.findUniqueOrThrow({
      where: { id: e.applicationId },
    });
    await expect(
      f.db.applicationRuntime.$transaction(async (tx) => {
        await installTenantContext(tx, w.id);
        await tx.verificationDecision.create({
          data: {
            applicationId: e.applicationId,
            requirementId: e.request.id,
            outcome: 'WAIVED',
            actorUserId: w.ownerUser,
            scopeRevision: application.verificationScopeRevision,
            provenance: 'NATIVE',
          },
        });
        await tx.$executeRaw`SELECT flush_document_human_effects(${agent.userId}::uuid,1,${grant.sid},${agent.id}::uuid,1,${e.applicationId}::uuid,${randomUUID()}::uuid)`;
      }),
    ).rejects.toThrow('Required audit');
    expect(
      await f.db.prisma.verificationDecision.count({
        where: { applicationId: e.applicationId },
      }),
    ).toBe(0);
  });
  it('keeps hidden WAITING document identities out of the internal OWNER reader', async () => {
    const e = await f.evidence(),
      w = f.workspaces[0];
    await f.finalize(e.file);
    await f.login(w.ownerUser);
    const grant = await f.db.prisma.sessionAuthGrant.findFirstOrThrow({
      where: { userId: w.ownerUser },
    });
    const page = () =>
      f.db.applicationRuntime.$transaction(async (tx) => {
        await installTenantContext(tx, w.id);
        return tx.$queryRaw<
          { event: { resourceId: string } }[]
        >`SELECT event FROM query_workspace_audit(${w.id}::uuid,${w.ownerUser}::uuid,${grant.sid},1,100,NULL,NULL)`;
      });
    expect((await page()).some((r) => r.event.resourceId === e.file.id)).toBe(
      true,
    );
    await f.db.prisma.application.update({
      where: { id: e.applicationId },
      data: { status: 'WAITING' },
    });
    expect((await page()).some((r) => r.event.resourceId === e.file.id)).toBe(
      false,
    );
  });
});
