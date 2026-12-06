import type { MessagingFixture } from './messaging.fixture';
import { RuntimeQueryCounter, samples } from './messaging-performance.fixture';
import { ApplicationConversationReadService } from '../src/application-conversation/application-conversation-read.service';
import { ConversationSide } from '../src/generated/prisma/enums';
import { installTenantContext } from '../src/provider-tenancy/tenant-context';

export async function measurePortfolio(
  f: MessagingFixture,
  w: Awaited<ReturnType<MessagingFixture['seed']>>,
  counter: RuntimeQueryCounter,
) {
  const ids: string[] = [];
  const listings: string[] = [];
  for (let i = 0; i < 2; i++) {
    const listing = await f.db.listing(w.id, w.owner, w.agents[0].id);
    await f.db.runtimeSql(w.id, async (c) => {
      await c.query('SELECT lock_workspace_ownership_revision($1,1)', [w.id]);
      await c.query(
        "UPDATE listings SET status='published',published_at=clock_timestamp() WHERE id=$1",
        [listing],
      );
    });
    listings.push(listing);
  }
  for (let i = 0; i < 10; i++) {
    const application = await f.db.prisma.application.create({
      data: {
        listingId: listings[Math.floor(i / 5)],
        applicantId: await f.db.user(),
        status: 'ACTIVE',
        activeAt: new Date(),
        conversation: { create: {} },
      },
      include: { conversation: true },
    });
    ids.push(application.id);
    await f.db.pool.query(
      `INSERT INTO application_messages(id,conversation_id,sequence,sender_type,body)
      SELECT gen_random_uuid(),$1,s,'applicant','portfolio' FROM generate_series(1,100) s`,
      [application.conversation!.id],
    );
  }
  const batch = (selected: string[]) =>
    f.db.applicationRuntime.$transaction(async (tx) => {
      await installTenantContext(tx, w.id);
      return f.app
        .get(ApplicationConversationReadService)
        .batch(tx, selected, ConversationSide.PROVIDER);
    });
  const small = await counter.measure(() => batch(ids.slice(0, 1)));
  const large = await counter.measure(() => batch(ids));
  expect(small.value.size).toBe(1);
  expect(large.value.size).toBe(10);
  expect(
    [...large.value.values()].every(
      (row) => row.historicalUnreadMessageCount === 100,
    ),
  ).toBe(true);
  expect(large.queries).toBe(small.queries);
  return {
    workload: 'portfolio',
    applications: ids.length,
    smallQueries: small.queries,
    largeQueries: large.queries,
    latency: await samples(() => batch(ids)),
  };
}
