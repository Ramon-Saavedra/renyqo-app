import * as bcrypt from 'bcrypt';
import { MessagingFixture } from './messaging.fixture';
import { ConversationSide } from '../src/generated/prisma/enums';
import { OwnerReassignment } from '../src/listing-assignments/owner-reassignment';
import type { Prisma } from '../src/generated/prisma/client';
import { installTenantContext } from '../src/provider-tenancy/tenant-context';
import { randomUUID } from 'node:crypto';

jest.setTimeout(120000);
describe('Member-aware read state over the restricted API', () => {
  const f = new MessagingFixture();
  let w: Awaited<ReturnType<MessagingFixture['seed']>>;
  let applicantId: string;
  const path = () =>
    `/api/v1/provider/applications/${w.applicationId}/conversation`;
  beforeAll(async () => {
    await f.start(3);
    w = await f.seed(0);
    applicantId = (
      await f.db.prisma.application.findUniqueOrThrow({
        where: { id: w.applicationId },
      })
    ).applicantId;
    await f.db.prisma.user.update({
      where: { id: applicantId },
      data: { passwordHash: await bcrypt.hash('StrongPass123', 12) },
    });
  });
  afterAll(() => f.stop());
  const as = async (userId: string) => {
    const client = await f.login(userId);
    return {
      client,
      summary: () =>
        client.get(path() + '/summary').set('x-workspace-id', w.id),
      read: (throughSequence: number) =>
        client
          .patch(path() + '/read')
          .set('x-workspace-id', w.id)
          .send({ throughSequence }),
      attention: () =>
        client
          .get(`/api/v1/provider/applications/${w.applicationId}/attention`)
          .set('x-workspace-id', w.id),
    };
  };
  async function reassign(target: string) {
    const listing = await f.db.prisma.listing.findUniqueOrThrow({
      where: { id: w.listingId },
    });
    await f.app.get(OwnerReassignment).run(await f.db.session(w.ownerUser), {
      workspaceId: w.id,
      listingId: w.listingId,
      targetMembershipId: target,
      expectedListingRevision: listing.revision,
      commandId: randomUUID(),
    });
  }

  it('keeps agency unread separate from each member cursor', async () => {
    const owner = await as(w.ownerUser);
    await owner.client
      .patch(path() + '/applicant-replies')
      .set('x-workspace-id', w.id)
      .send({ applicantRepliesEnabled: true })
      .expect(200);
    const applicant = await f.login(applicantId);
    for (let n = 0; n < 23; n++)
      await applicant
        .post(
          `/api/v1/applicant/applications/${w.applicationId}/conversation/messages`,
        )
        .send({ body: `Applicant ${n + 1}` })
        .expect(201);
    const agent = await as(w.agents[0].userId);
    await agent.client
      .post(path() + '/messages')
      .set('x-workspace-id', w.id)
      .send({ body: 'Provider note' })
      .expect(201);
    const first = await agent.read(20);
    expect(first.body).toMatchObject({
      markedCount: 20,
      personalThroughSequence: 20,
      personalAcknowledgedCount: 20,
    });
    expect((await agent.summary()).body).toMatchObject({
      unreadCount: 3,
      pendingPersonalReviewCount: 0,
      personalThroughSequence: 20,
    });
    expect((await owner.summary()).body).toMatchObject({
      unreadCount: 3,
      pendingPersonalReviewCount: 20,
      personalThroughSequence: null,
    });
    expect((await agent.attention()).body).toMatchObject({
      historicalUnreadMessageCount: 3,
      actionableUnreadMessageCount: 3,
    });
    const offPage = await agent.client
      .get('/api/v1/provider/attention?offset=50&limit=1')
      .set('x-workspace-id', w.id)
      .expect(200);
    const page = offPage.body as {
      totals: { actionableUnreadMessageCount: number };
      items: unknown[];
    };
    expect(page.totals.actionableUnreadMessageCount).toBe(3);
    expect(page.items).toEqual([]);
    const outsider = await as(w.agents[1].userId);
    await outsider.summary().expect(404);
    await reassign(w.agents[1].id);
    await agent.summary().expect(404);
    const next = await as(w.agents[1].userId);
    expect((await next.summary()).body).toMatchObject({
      unreadCount: 3,
      pendingPersonalReviewCount: 20,
      personalThroughSequence: null,
    });
    expect((await next.attention()).body).toMatchObject({
      historicalUnreadMessageCount: 3,
      actionableUnreadMessageCount: 3,
    });
    const providerView = await next.client
      .get(path())
      .set('x-workspace-id', w.id)
      .expect(200);
    const detail = providerView.body as {
      conversationId: string;
      messages: {
        sequence: number;
        firstReader?: { snapshot?: { actorDisplayNameAtTime?: string } };
      }[];
    };
    const firstReader = detail.messages.find(
      (message) => message.sequence === 1,
    )?.firstReader;
    expect(firstReader?.snapshot?.actorDisplayNameAtTime).toEqual(
      expect.any(String),
    );
    const applicantView = await applicant
      .get(`/api/v1/applicant/applications/${w.applicationId}/conversation`)
      .expect(200);
    const hidden = JSON.stringify(applicantView.body);
    expect(hidden).not.toContain('firstReader');
    expect(hidden).not.toContain('pendingPersonalReviewCount');
    expect(hidden).not.toContain('personalThroughSequence');
    expect(hidden).not.toContain(w.agents[0].id);
    expect(hidden).not.toContain(
      firstReader?.snapshot?.actorDisplayNameAtTime ?? 'missing-name',
    );
    const cursorBefore =
      await f.db.prisma.conversationMemberReadState.findUniqueOrThrow({
        where: {
          conversationId_membershipId: {
            conversationId: detail.conversationId,
            membershipId: w.agents[0].id,
          },
        },
      });
    const second = await next.read(24);
    expect(second.body).toMatchObject({
      markedCount: 3,
      personalThroughSequence: 24,
      personalAcknowledgedCount: 23,
    });
    expect((await next.summary()).body).toMatchObject({
      unreadCount: 0,
      pendingPersonalReviewCount: 0,
      personalThroughSequence: 24,
    });
    expect((await owner.summary()).body).toMatchObject({
      unreadCount: 0,
      pendingPersonalReviewCount: 23,
      personalThroughSequence: null,
    });
    const cursorAfter =
      await f.db.prisma.conversationMemberReadState.findUniqueOrThrow({
        where: {
          conversationId_membershipId: {
            conversationId: cursorBefore.conversationId,
            membershipId: w.agents[0].id,
          },
        },
      });
    expect(cursorAfter).toMatchObject({
      throughSequence: 20,
      advancedAt: cursorBefore.advancedAt,
    });
    const readers = await f.db.prisma.applicationMessage.findMany({
      where: {
        conversationId: cursorBefore.conversationId,
        senderType: 'APPLICANT',
      },
      orderBy: { sequence: 'asc' },
    });
    expect(readers[0].firstReaderMembershipId).toBe(w.agents[0].id);
    expect(readers[20].firstReaderMembershipId).toBe(w.agents[1].id);
    expect(readers[0].firstReaderSnapshot).toBeTruthy();
    await reassign(w.agents[0].id);
    const restored = await as(w.agents[0].userId);
    expect((await restored.summary()).body).toMatchObject({
      unreadCount: 0,
      pendingPersonalReviewCount: 3,
      personalThroughSequence: 20,
    });
    const repeated = await restored.read(24);
    expect(repeated.body).toMatchObject({
      markedCount: 0,
      personalThroughSequence: 24,
      personalAcknowledgedCount: 3,
    });
    const lower = await restored.read(5);
    expect(lower.body).toMatchObject({
      markedCount: 0,
      personalThroughSequence: 24,
      personalAcknowledgedCount: 0,
    });
    await restored.read(99).expect(400);
    const events = await f.db.prisma.outboxEvent.findMany({
      where: {
        applicationId: w.applicationId,
        type: 'conversation.read.advanced',
      },
    });
    expect(events).toHaveLength(2);
    expect(JSON.stringify(events)).not.toContain(w.agents[0].id);
    expect(JSON.stringify(events)).not.toContain('Applicant 1');
  });

  it('does not count provider messages for either provider-side counter', async () => {
    const seeded = await f.seed(1);
    const owner = await f.login(seeded.ownerUser);
    const base = `/api/v1/provider/applications/${seeded.applicationId}/conversation`;
    await owner
      .post(base + '/messages')
      .set('x-workspace-id', seeded.id)
      .send({ body: 'Only the agency spoke' })
      .expect(201);
    const summary = await owner
      .get(base + '/summary')
      .set('x-workspace-id', seeded.id)
      .expect(200);
    expect(summary.body).toMatchObject({
      unreadCount: 0,
      pendingPersonalReviewCount: 0,
      personalThroughSequence: null,
    });
    const read = await owner
      .patch(base + '/read')
      .set('x-workspace-id', seeded.id)
      .send({ throughSequence: 1 })
      .expect(200);
    expect(read.body).toMatchObject({
      markedCount: 0,
      personalAcknowledgedCount: 0,
      personalThroughSequence: 1,
    });
    expect(
      (
        await owner
          .get(base + '/summary')
          .set('x-workspace-id', seeded.id)
          .expect(200)
      ).body,
    ).toMatchObject({ unreadCount: 0, pendingPersonalReviewCount: 0 });
  });

  it('rejects acknowledgement when capability, session, membership or visibility is gone', async () => {
    const seeded = await f.seed(2);
    const base = `/api/v1/provider/applications/${seeded.applicationId}/conversation`;
    const agent = await f.login(seeded.agents[0].userId);
    await agent
      .post(base + '/messages')
      .set('x-workspace-id', seeded.id)
      .send({ body: 'Before revocation' })
      .expect(201);
    const restricted = f.restrictAgents(['APPLICATION_READ']);
    try {
      await agent
        .patch(base + '/read')
        .set('x-workspace-id', seeded.id)
        .send({ throughSequence: 1 })
        .expect(403);
    } finally {
      restricted.mockRestore();
    }
    const actor = await f.actor(seeded, seeded.agents[0].userId);
    await f.db.prisma.user.update({
      where: { id: seeded.agents[0].userId },
      data: { authVersion: { increment: 1 } },
    });
    await expect(
      f.conversations.markRead(
        seeded.applicationId,
        actor,
        ConversationSide.PROVIDER,
        1,
      ),
    ).rejects.toThrow();
    const revise = async (
      change: (tx: Prisma.TransactionClient) => Promise<unknown>,
    ) => {
      await f.db.tx(async (tx) => {
        await installTenantContext(tx, seeded.id);
        const [row] = await tx.$queryRaw<{ ownership_revision: number }[]>`
          SELECT ownership_revision FROM provider_workspaces WHERE id=${seeded.id}::uuid`;
        await tx.$executeRaw`SELECT lock_workspace_ownership_revision(${seeded.id}::uuid, ${row.ownership_revision})`;
        await change(tx);
      });
    };
    await revise((tx) =>
      tx.workspaceMembership.update({
        where: { id: seeded.owner },
        data: { status: 'SUSPENDED' },
      }),
    );
    const owner = await f.login(seeded.ownerUser);
    await owner
      .get(base + '/summary')
      .set('x-workspace-id', seeded.id)
      .expect(404);
    await revise(async (tx) => {
      await tx.workspaceMembership.update({
        where: { id: seeded.owner },
        data: { status: 'ACTIVE' },
      });
      await tx.application.update({
        where: { id: seeded.applicationId },
        data: { status: 'WAITING' },
      });
    });
    await owner
      .get(base + '/summary')
      .set('x-workspace-id', seeded.id)
      .expect(404);
    expect(
      await f.db.prisma.conversationMemberReadState.count({
        where: { membershipId: seeded.agents[0].id },
      }),
    ).toBe(0);
  });
});
