import { randomUUID } from 'node:crypto';
import { MessagingFixture } from './messaging.fixture';
import { deferred } from './provider-authorization.fixture';
import { ApplicationMessageService } from '../src/application-conversation/application-message.service';
import { ApplicationConversationPermissionService } from '../src/application-conversation/application-conversation-permission.service';
import { ConversationSide } from '../src/generated/prisma/enums';
import { OwnerReassignment } from '../src/listing-assignments/owner-reassignment';
import { ConversationOutboxProducer } from '../src/outbox/conversation-outbox.producer';

jest.setTimeout(60000);
describe('Member read acknowledgement under observed locks', () => {
  const f = new MessagingFixture();
  let w: Awaited<ReturnType<MessagingFixture['seed']>>;
  let conversation: string;
  beforeAll(async () => {
    await f.start(1);
    w = await f.seed(0);
    const owner = await f.actor(w, w.ownerUser);
    await f.app
      .get(ApplicationConversationPermissionService)
      .setApplicantReplies(w.applicationId, owner, true);
    const applicantId = (
      await f.db.prisma.application.findUniqueOrThrow({
        where: { id: w.applicationId },
      })
    ).applicantId;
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
  async function blocked(pidQuery: string, values: readonly unknown[]) {
    const deadline = Date.now() + 1500;
    while (Date.now() < deadline) {
      const { rows } = await f.db.pool.query(pidQuery, [...values]);
      if (rows.length) return true;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return false;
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
  it('serializes two members and keeps the first reader', async () => {
    const gate = holdRead();
    const first = f.conversations.markRead(
      w.applicationId,
      await f.actor(w, w.ownerUser),
      ConversationSide.PROVIDER,
      2,
    );
    await gate.entered.promise;
    const second = f.conversations.markRead(
      w.applicationId,
      await f.actor(w, w.agents[0].userId),
      ConversationSide.PROVIDER,
      2,
    );
    try {
      expect(
        await blocked(
          'SELECT pid FROM pg_stat_activity WHERE usename=$1 AND cardinality(pg_blocking_pids(pid))>0',
          [f.db.applicationLogin],
        ),
      ).toBe(true);
    } finally {
      gate.release.resolve();
    }
    const [a, b] = await Promise.all([first, second]);
    const counts = [a.markedCount, b.markedCount].sort();
    expect(counts).toEqual([0, 2]);
    const readers = await f.db.prisma.applicationMessage.findMany({
      where: { conversationId: conversation, senderType: 'APPLICANT' },
    });
    expect(
      new Set(readers.map((row) => row.firstReaderMembershipId)).size,
    ).toBe(1);
    const cursors = await f.db.prisma.conversationMemberReadState.findMany({
      where: { conversationId: conversation },
    });
    expect(cursors.map((row) => row.membershipId).sort()).toEqual(
      [w.owner, w.agents[0].id].sort(),
    );
    const events = await f.db.prisma.outboxEvent.count({
      where: {
        conversationId: conversation,
        type: 'conversation.read.advanced',
      },
    });
    expect(events).toBe(1);
  });

  it('does not let a lower same-member acknowledgement regress the cursor', async () => {
    const gate = holdRead();
    const higher = f.conversations.markRead(
      w.applicationId,
      await f.actor(w, w.ownerUser),
      ConversationSide.PROVIDER,
      2,
    );
    await gate.entered.promise;
    const lower = f.conversations.markRead(
      w.applicationId,
      await f.actor(w, w.ownerUser),
      ConversationSide.PROVIDER,
      1,
    );
    try {
      expect(
        await blocked(
          'SELECT pid FROM pg_stat_activity WHERE usename=$1 AND cardinality(pg_blocking_pids(pid))>0',
          [f.db.applicationLogin],
        ),
      ).toBe(true);
    } finally {
      gate.release.resolve();
    }
    await Promise.all([higher, lower]);
    const cursor =
      await f.db.prisma.conversationMemberReadState.findUniqueOrThrow({
        where: {
          conversationId_membershipId: {
            conversationId: conversation,
            membershipId: w.owner,
          },
        },
      });
    expect(cursor.throughSequence).toBe(2);
  });

  it('rolls back acknowledgement and cursor together', async () => {
    const applicantId = (
      await f.db.prisma.application.findUniqueOrThrow({
        where: { id: w.applicationId },
      })
    ).applicantId;
    const created = await f.conversations.send(
      w.applicationId,
      await f.db.session(applicantId),
      ConversationSide.APPLICANT,
      'Rolled back',
    );
    const outbox = f.app.get(ConversationOutboxProducer);
    jest.spyOn(outbox, 'readAdvanced').mockImplementation(() => {
      throw new Error('stop before commit');
    });
    await expect(
      f.conversations.markRead(
        w.applicationId,
        await f.actor(w, w.ownerUser),
        ConversationSide.PROVIDER,
        created.sequence,
      ),
    ).rejects.toThrow('stop before commit');
    const after = await f.db.prisma.applicationMessage.findUniqueOrThrow({
      where: { id: created.id },
    });
    expect(after.readAt).toBeNull();
    expect(after.firstReaderMembershipId).toBeNull();
    const cursor = await f.db.prisma.conversationMemberReadState.findUnique({
      where: {
        conversationId_membershipId: {
          conversationId: conversation,
          membershipId: w.owner,
        },
      },
    });
    expect(cursor?.throughSequence ?? 0).toBeLessThan(created.sequence);
  });

  it('keeps a committed cursor when reassignment is blocked behind it', async () => {
    const gate = holdRead();
    const reading = f.conversations.markRead(
      w.applicationId,
      await f.actor(w, w.agents[0].userId),
      ConversationSide.PROVIDER,
      2,
    );
    await gate.entered.promise;
    const listing = await f.db.prisma.listing.findUniqueOrThrow({
      where: { id: w.listingId },
    });
    const moving = f.app
      .get(OwnerReassignment)
      .run(await f.db.session(w.ownerUser), {
        workspaceId: w.id,
        listingId: w.listingId,
        targetMembershipId: w.agents[1].id,
        expectedListingRevision: listing.revision,
        commandId: randomUUID(),
      });
    try {
      expect(
        await blocked(
          'SELECT pid FROM pg_stat_activity WHERE usename=$1 AND cardinality(pg_blocking_pids(pid))>0',
          [f.db.applicationLogin],
        ),
      ).toBe(true);
    } finally {
      gate.release.resolve();
    }
    await reading;
    await moving;
    const cursor = await f.db.prisma.conversationMemberReadState.findUnique({
      where: {
        conversationId_membershipId: {
          conversationId: conversation,
          membershipId: w.agents[0].id,
        },
      },
    });
    expect(cursor?.throughSequence).toBe(2);
    await expect(
      f.conversations.summary(
        w.applicationId,
        await f.actor(w, w.agents[0].userId),
        ConversationSide.PROVIDER,
      ),
    ).rejects.toThrow();
  });
});
