import { MessagingFixture } from './messaging.fixture';
import { ApplicationConversationPermissionService } from '../src/application-conversation/application-conversation-permission.service';
import { ConversationSide } from '../src/generated/prisma/enums';
import {
  RuntimeQueryCounter,
  counterPlans,
  samples,
  savePerformance,
} from './messaging-performance.fixture';
import { measurePortfolio } from './messaging-performance-portfolio.fixture';
import { installTenantContext } from '../src/provider-tenancy/tenant-context';

jest.setTimeout(300000);
describe('Member read-state performance on large histories', () => {
  const f = new MessagingFixture();
  const measurements: unknown[] = [];
  let counter: RuntimeQueryCounter;
  let portfolioMeasured = false;
  beforeAll(async () => {
    await f.start(3);
    counter = new RuntimeQueryCounter(f.db.applicationPool);
  });
  afterAll(async () => {
    counter?.stop();
    savePerformance(measurements);
    await f.stop();
  });

  it.each(
    [100, 1000, 10000].flatMap((size) =>
      [1, 2, 3].map((sample) => ({ size, sample })),
    ),
  )(
    'atomically acknowledges all $size messages, sample $sample',
    async ({ size }) => {
      const w = await f.seed(size === 100 ? 0 : size === 1000 ? 1 : 2);
      const owner = await f.actor(w, w.ownerUser);
      const agent = await f.actor(w, w.agents[0].userId);
      await f.app
        .get(ApplicationConversationPermissionService)
        .setApplicantReplies(w.applicationId, owner, true);
      const conversation = await f.db.prisma.applicationConversation.upsert({
        where: { applicationId: w.applicationId },
        create: { applicationId: w.applicationId },
        update: {},
      });
      await f.db.pool.query(
        `INSERT INTO application_messages(id,conversation_id,sequence,sender_type,body)
      SELECT gen_random_uuid(),$1,s,'applicant','bulk' FROM generate_series(1,$2) s`,
        [conversation.id, size],
      );
      const read = (actor: typeof owner, through: number) =>
        f.conversations.markRead(
          w.applicationId,
          actor,
          ConversationSide.PROVIDER,
          through,
        );
      const summary = (actor = agent) =>
        f.conversations.summary(
          w.applicationId,
          actor,
          ConversationSide.PROVIDER,
        );
      const before = await summary();
      expect(before).toMatchObject({
        unreadCount: size,
        pendingPersonalReviewCount: 0,
      });
      const unreadPlans = await counterPlans(
        f,
        w.id,
        conversation.id,
        w.agents[0].id,
      );
      const lockSamples: unknown[] = [];
      let observing = true;
      const observer = (async () => {
        while (observing) {
          const result = await f.db.pool.query<{
            wait_event_type: string | null;
            transaction_ms: string;
            blockers: number;
          }>(
            `SELECT wait_event_type,extract(epoch FROM clock_timestamp()-xact_start)*1000 AS transaction_ms,
          cardinality(pg_blocking_pids(pid)) AS blockers FROM pg_stat_activity WHERE usename=$1 AND state='active'`,
            [f.db.applicationLogin],
          );
          lockSamples.push(...result.rows);
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      })();
      let full;
      try {
        full = await counter.measure(() => read(owner, size));
      } finally {
        observing = false;
        await observer;
      }
      expect(full.value).toMatchObject({
        markedCount: size,
        personalThroughSequence: size,
        personalAcknowledgedCount: size,
      });
      expect(await summary()).toMatchObject({
        unreadCount: 0,
        pendingPersonalReviewCount: size,
        personalThroughSequence: null,
      });
      const acknowledgedPlans = await counterPlans(
        f,
        w.id,
        conversation.id,
        w.agents[0].id,
      );
      const summaryLatency = await samples(() => summary());
      const http = await f.login(w.agents[0].userId);
      const httpSummary = await samples(async () => {
        const response = await http
          .get(
            `/api/v1/provider/applications/${w.applicationId}/conversation/summary`,
          )
          .set('x-workspace-id', w.id)
          .expect(200);
        expect(response.body).toMatchObject({
          unreadCount: 0,
          pendingPersonalReviewCount: size,
        });
      });
      const pagination = await samples(() =>
        f.conversations.detail(
          w.applicationId,
          agent,
          ConversationSide.PROVIDER,
          { afterSequence: 0, limit: 50 },
        ),
      );
      const personal = await counter.measure(() =>
        read(agent, Math.floor(size / 2)),
      );
      expect(personal.value).toMatchObject({
        markedCount: 0,
        personalAcknowledgedCount: Math.floor(size / 2),
      });
      expect(await summary()).toMatchObject({
        pendingPersonalReviewCount: size - Math.floor(size / 2),
      });
      const personalRest = await counter.measure(() => read(agent, size));
      const repeated = await counter.measure(() => read(agent, size));
      const lower = await counter.measure(() => read(agent, 1));
      expect(repeated.value).toMatchObject({
        markedCount: 0,
        personalAcknowledgedCount: 0,
        personalThroughSequence: size,
      });
      expect(lower.value).toEqual(repeated.value);
      // Mixed history: provider messages never increase provider-side counters.
      const sent = await f.send(w.applicationId, owner, 'Agency response');
      await f.db.pool.query(
        `INSERT INTO application_messages(id,conversation_id,sequence,sender_type,body)
      SELECT gen_random_uuid(),$1,s,'applicant','increment' FROM generate_series($2::int,$3::int) s`,
        [conversation.id, sent.sequence + 1, sent.sequence + 10],
      );
      expect(await summary()).toMatchObject({
        unreadCount: 10,
        pendingPersonalReviewCount: 0,
      });
      const incremental = await counter.measure(() =>
        read(agent, sent.sequence + 10),
      );
      expect(incremental.value).toMatchObject({
        markedCount: 10,
        personalAcknowledgedCount: 10,
      });
      expect(await summary()).toMatchObject({
        unreadCount: 0,
        pendingPersonalReviewCount: 0,
      });
      expect(await summary(owner)).toMatchObject({
        unreadCount: 0,
        pendingPersonalReviewCount: 10,
        personalThroughSequence: size,
      });
      const rows = await f.db.prisma.applicationMessage.findMany({
        where: { conversationId: conversation.id, senderType: 'APPLICANT' },
      });
      expect(
        rows.filter((row) => row.firstReaderMembershipId === w.owner),
      ).toHaveLength(size);
      expect(
        rows.filter((row) => row.firstReaderMembershipId === w.agents[0].id),
      ).toHaveLength(10);
      expect(
        rows.every(
          (row) => row.readAt !== null && row.firstReaderSnapshot !== null,
        ),
      ).toBe(true);
      expect(
        await f.db.prisma.conversationMemberReadState.count({
          where: { conversationId: conversation.id },
        }),
      ).toBe(2);
      expect(
        await f.db.prisma.outboxEvent.count({
          where: {
            conversationId: conversation.id,
            type: 'conversation.read.advanced',
          },
        }),
      ).toBe(2);
      const one = await counter.measure(() =>
        f.db.applicationRuntime.$transaction(async (tx) => {
          await installTenantContext(tx, w.id);
          return tx.applicationMessage.count({
            where: {
              conversationId: conversation.id,
              senderType: 'APPLICANT',
              readAt: null,
            },
          });
        }),
      );
      measurements.push({
        size,
        full,
        personal,
        personalRest,
        repeated,
        lower,
        incremental,
        summaryLatency,
        httpSummary,
        pagination,
        unreadPlans,
        acknowledgedPlans,
        lockSamples,
        primaryCountService: one,
        messageRows: size + 11,
        cursorRows: 2,
      });
      if (size === 10000 && !portfolioMeasured) {
        portfolioMeasured = true;
        measurements.push(await measurePortfolio(f, w, counter));
      }
    },
  );
});
