import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { MessagingFixture } from './messaging.fixture';
import { DocumentWorkerFixture } from './document-worker.fixture';
import { assertMessagingRuntime } from '../src/application-conversation/messaging-runtime-verifier';

jest.setTimeout(60000);
describe('Messaging SQL integrity and FORCE RLS with restricted logins', () => {
  const f = new MessagingFixture();
  const worker = new DocumentWorkerFixture(f.db);
  let w: Awaited<ReturnType<MessagingFixture['seed']>>, other: typeof w;
  let id: string, conversation: string;
  beforeAll(async () => {
    await f.start(2);
    w = await f.seed(0);
    other = await f.seed(1);
    const sent = await f.send(w.applicationId, await f.actor(w, w.ownerUser));
    id = sent.id;
    conversation = (
      await f.db.prisma.applicationMessage.findUniqueOrThrow({ where: { id } })
    ).conversationId;
    await worker.start();
  });
  afterAll(async () => {
    try {
      await worker.stop();
    } finally {
      await f.stop();
    }
  });
  async function stamp(c: PoolClient) {
    await c.query(
      "SELECT set_config('app.member_actor_snapshot',build_member_actor_snapshot($1,$2,$3)::text,true),set_config('app.member_actor_xid',pg_current_xact_id()::text,true)",
      [w.id, w.owner, w.ownerUser],
    );
  }
  function insert(
    c: PoolClient,
    member: string | null,
    snapshot: unknown = null,
    side = 'provider',
  ) {
    return c.query(
      `INSERT INTO application_messages(id,conversation_id,sequence,sender_type,body,sender_membership_id,sender_snapshot)
      VALUES($1,$2,99,$3,'Integrity test',$4,$5)`,
      [randomUUID(), conversation, side, member, snapshot],
    );
  }
  it('requires FORCE RLS and safe runtime grants', async () => {
    await expect(
      assertMessagingRuntime(f.db.applicationRuntime),
    ).resolves.toBeUndefined();
    const rows = await f.db.pool.query(
      "SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid IN('application_messages'::regclass,'application_conversations'::regclass)",
    );
    expect(rows.rows).toEqual([
      { relrowsecurity: true, relforcerowsecurity: true },
      { relrowsecurity: true, relforcerowsecurity: true },
    ]);
    const narrow = await f.db.pool.query<{
      messages: boolean;
      metadata: boolean;
    }>(
      `SELECT has_table_privilege('renyqo_workspace_invariants','application_messages','SELECT') AS messages,
       has_column_privilege('renyqo_workspace_invariants','application_conversations','applicant_replies_enabled','SELECT') AS metadata`,
    );
    expect(narrow.rows).toEqual([{ messages: false, metadata: false }]);
  });
  it('hides messages/conversations without context or under a foreign tenant in SQL and ORM', async () => {
    expect(await f.db.applicationRuntime.applicationMessage.findMany()).toEqual(
      [],
    );
    for (const tenant of [null, other.id])
      await f.db.applicationSql(tenant, async (c) => {
        expect(
          (
            await c.query('SELECT id FROM application_messages WHERE id=$1', [
              id,
            ])
          ).rows,
        ).toEqual([]);
        expect(
          (
            await c.query(
              'SELECT id FROM application_conversations WHERE id=$1',
              [conversation],
            )
          ).rows,
        ).toEqual([]);
        expect(
          (
            await c.query(
              'UPDATE application_messages SET read_at=clock_timestamp() WHERE id=$1',
              [id],
            )
          ).rowCount,
        ).toBe(0);
      });
    await f.db.applicationSql(w.id, async (c) => {
      expect(
        (await c.query('SELECT id FROM application_messages WHERE id=$1', [id]))
          .rowCount,
      ).toBe(1);
    });
  });
  it.each([
    'missing',
    'unstamped',
    'foreign',
    'fabricated',
    'applicant',
  ] as const)('rejects %s attribution', async (kind) => {
    await expect(
      f.db.applicationSql(w.id, async (c) => {
        if (kind !== 'unstamped') await stamp(c);
        return insert(
          c,
          kind === 'missing'
            ? null
            : kind === 'foreign'
              ? other.owner
              : w.owner,
          kind === 'fabricated' ? {} : null,
          kind === 'applicant' ? 'applicant' : 'provider',
        );
      }),
    ).rejects.toThrow();
  });
  it.each([
    'id',
    'conversation_id',
    'sequence',
    'body',
    'sender_type',
    'sender_membership_id',
    'sender_snapshot',
    'created_at',
  ] as const)('rejects rewriting %s', async (column) => {
    const expressions = {
      id: 'gen_random_uuid()',
      conversation_id: 'gen_random_uuid()',
      sequence: '100',
      body: "'Changed'",
      sender_type: "'applicant'",
      sender_membership_id: 'NULL',
      sender_snapshot: 'NULL',
      created_at: 'clock_timestamp()',
    };
    await expect(
      f.db.applicationSql(w.id, (c) =>
        c.query(
          `UPDATE application_messages SET ${column}=${expressions[column]} WHERE id=$1`,
          [id],
        ),
      ),
    ).rejects.toThrow();
  });
  it('allows the first shared read acknowledgement and rejects its reset', async () => {
    await f.db.applicationSql(w.id, (c) =>
      c.query(
        'UPDATE application_messages SET read_at=clock_timestamp() WHERE id=$1',
        [id],
      ),
    );
    await expect(
      f.db.applicationSql(w.id, (c) =>
        c.query('UPDATE application_messages SET read_at=NULL WHERE id=$1', [
          id,
        ]),
      ),
    ).rejects.toThrow();
  });
  it('does not retain a tenant after commit/rollback or trust a stale session stamp', async () => {
    const c = await f.db.applicationPool.connect();
    try {
      for (const completion of ['COMMIT', 'ROLLBACK']) {
        await c.query('BEGIN');
        await c.query(
          "SELECT set_config('app.workspace_id',$1,true),set_config('app.tenant_xid',pg_current_xact_id()::text,true)",
          [w.id],
        );
        expect(
          (
            await c.query('SELECT id FROM application_messages WHERE id=$1', [
              id,
            ])
          ).rowCount,
        ).toBe(1);
        await c.query(completion);
        expect(
          (await c.query('SELECT id FROM application_messages')).rowCount,
        ).toBe(0);
      }
      await c.query(
        "SELECT set_config('app.workspace_id',$1,false),set_config('app.tenant_xid',pg_current_xact_id()::text,false)",
        [w.id],
      );
      expect(
        (await c.query('SELECT id FROM application_messages')).rowCount,
      ).toBe(0);
    } finally {
      await c.query('RESET ALL');
      c.release();
    }
  });
  it('denies table access and routing to the physical document worker login', async () => {
    const c = new Pool({
      connectionString: worker.url,
      options: `-c search_path=${f.db.schema}`,
    });
    try {
      for (const table of [
        'application_messages',
        'application_conversations',
        'conversation_member_read_states',
      ])
        await expect(c.query(`SELECT * FROM ${table}`)).rejects.toMatchObject({
          code: '42501',
        });
      await expect(
        c.query('SELECT * FROM resolve_conversation_delivery($1,$2,$3,$4)', [
          randomUUID(),
          w.applicationId,
          conversation,
          'conversation.message.created',
        ]),
      ).rejects.toMatchObject({ code: '42501' });
    } finally {
      await c.end();
    }
  });
  it('resolves only persisted matching events and never exposes provider recipients', async () => {
    const event = await f.db.prisma.outboxEvent.findFirstOrThrow({
      where: {
        conversationId: conversation,
        type: 'conversation.message.created',
      },
    });
    const query = (eventId: string, appId: string) =>
      f.db.applicationRuntime.$queryRawUnsafe<{ user_id: string }[]>(
        'SELECT * FROM resolve_conversation_delivery($1::uuid,$2::uuid,$3::uuid,$4)',
        eventId,
        appId,
        conversation,
        event.type,
      );
    expect(await query(randomUUID(), w.applicationId)).toEqual([]);
    expect(await query(event.id, other.applicationId)).toEqual([]);
    const app = await f.db.prisma.application.findUniqueOrThrow({
      where: { id: w.applicationId },
    });
    expect(await query(event.id, w.applicationId)).toEqual([
      { user_id: app.applicantId },
    ]);
    expect(
      await f.db.applicationRuntime.applicationConversation.findMany(),
    ).toEqual([]);
  });
});
