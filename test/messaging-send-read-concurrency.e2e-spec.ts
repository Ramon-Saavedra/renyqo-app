import { MessagingFixture } from './messaging.fixture';
import { deferred } from './provider-authorization.fixture';
import { ApplicationMessageService } from '../src/application-conversation/application-message.service';
import { ApplicationConversationPermissionService } from '../src/application-conversation/application-conversation-permission.service';
import { ConversationSide } from '../src/generated/prisma/enums';

jest.setTimeout(60000);
describe('Applicant send versus provider mark-read ordering', () => {
  const f = new MessagingFixture();
  let index = 0;
  let w: Awaited<ReturnType<MessagingFixture['seed']>>;
  let conversation: string;
  let applicantId: string;
  beforeAll(() => f.start(5));
  beforeEach(async () => {
    w = await f.seed(index++);
    applicantId = (
      await f.db.prisma.application.findUniqueOrThrow({
        where: { id: w.applicationId },
      })
    ).applicantId;
    await f.app
      .get(ApplicationConversationPermissionService)
      .setApplicantReplies(
        w.applicationId,
        await f.actor(w, w.ownerUser),
        true,
      );
    const applicant = await f.db.session(applicantId);
    for (const body of ['One', 'Two'])
      await f.conversations.send(
        w.applicationId,
        applicant,
        ConversationSide.APPLICANT,
        body,
      );
    conversation = (
      await f.db.prisma.applicationConversation.findUniqueOrThrow({
        where: { applicationId: w.applicationId },
      })
    ).id;
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(() => f.stop());
  async function blocked() {
    const deadline = Date.now() + 1500;
    while (Date.now() < deadline) {
      const { rows } = await f.db.pool.query(
        'SELECT pid FROM pg_stat_activity WHERE usename=$1 AND cardinality(pg_blocking_pids(pid))>0',
        [f.db.applicationLogin],
      );
      if (rows.length) return true;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return false;
  }
  function holdSend() {
    const entered = deferred(),
      release = deferred();
    const service = f.app.get(ApplicationMessageService);
    const original = service.appendWithinTransaction.bind(service);
    jest
      .spyOn(service, 'appendWithinTransaction')
      .mockImplementation(async (...args) => {
        entered.resolve();
        await release.promise;
        return original(...args);
      });
    return { entered, release };
  }
  function holdRead() {
    const entered = deferred(),
      release = deferred();
    const service = f.app.get(ApplicationMessageService);
    const original = service.markProviderReadWithinTransaction.bind(service);
    jest
      .spyOn(service, 'markProviderReadWithinTransaction')
      .mockImplementation(async (...args) => {
        entered.resolve();
        await release.promise;
        return original(...args);
      });
    return { entered, release };
  }

  it('keeps a newly committed applicant message unread when send wins the listing lock first', async () => {
    const gate = holdSend();
    const send = f.conversations.send(
      w.applicationId,
      await f.db.session(applicantId),
      ConversationSide.APPLICANT,
      'After cutoff',
    );
    await gate.entered.promise;
    const read = f.conversations.markRead(
      w.applicationId,
      await f.actor(w, w.ownerUser),
      ConversationSide.PROVIDER,
      2,
    );
    try {
      expect(await blocked()).toBe(true);
    } finally {
      gate.release.resolve();
    }
    const [created, acknowledged] = await Promise.all([send, read]);
    expect(acknowledged).toMatchObject({
      markedCount: 2,
      personalThroughSequence: 2,
    });
    const row = await f.db.prisma.applicationMessage.findUniqueOrThrow({
      where: { id: created.id },
    });
    expect(row).toMatchObject({
      sequence: 3,
      readAt: null,
      firstReaderMembershipId: null,
    });
    expect(
      await f.db.prisma.conversationMemberReadState.findUniqueOrThrow({
        where: {
          conversationId_membershipId: {
            conversationId: conversation,
            membershipId: w.owner,
          },
        },
      }),
    ).toMatchObject({ throughSequence: 2 });
    const summary = await f.conversations.summary(
      w.applicationId,
      await f.actor(w, w.ownerUser),
      ConversationSide.PROVIDER,
    );
    expect(summary.unreadCount).toBe(1);
    expect(summary.pendingPersonalReviewCount).toBe(0);
    expect(
      await f.db.prisma.outboxEvent.count({
        where: {
          conversationId: conversation,
          type: 'conversation.read.advanced',
        },
      }),
    ).toBe(1);
  });

  it('keeps a newly committed applicant message unread when mark-read wins the listing lock first', async () => {
    const gate = holdRead();
    const read = f.conversations.markRead(
      w.applicationId,
      await f.actor(w, w.ownerUser),
      ConversationSide.PROVIDER,
      2,
    );
    await gate.entered.promise;
    const send = f.conversations.send(
      w.applicationId,
      await f.db.session(applicantId),
      ConversationSide.APPLICANT,
      'After acknowledgment',
    );
    try {
      expect(await blocked()).toBe(true);
    } finally {
      gate.release.resolve();
    }
    const [acknowledged, created] = await Promise.all([read, send]);
    expect(acknowledged.personalThroughSequence).toBe(2);
    expect(created.sequence).toBe(3);
    expect(
      await f.db.prisma.applicationMessage.findUniqueOrThrow({
        where: { id: created.id },
      }),
    ).toMatchObject({ readAt: null, firstReaderMembershipId: null });
    const summary = await f.conversations.summary(
      w.applicationId,
      await f.actor(w, w.ownerUser),
      ConversationSide.PROVIDER,
    );
    expect(summary.unreadCount).toBe(1);
    expect(
      await f.db.prisma.conversationMemberReadState.findUniqueOrThrow({
        where: {
          conversationId_membershipId: {
            conversationId: conversation,
            membershipId: w.owner,
          },
        },
      }),
    ).toMatchObject({ throughSequence: 2 });
  });
});
