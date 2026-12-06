import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { MessagingFixture } from './messaging.fixture';
import { DocumentWorkerFixture } from './document-worker.fixture';
import { assertMessagingRuntime } from '../src/application-conversation/messaging-runtime-verifier';

jest.setTimeout(60000);
describe('Member read-state integrity, RLS and query shape', () => {
  const f = new MessagingFixture();
  const worker = new DocumentWorkerFixture(f.db);
  let w: Awaited<ReturnType<MessagingFixture['seed']>>, other: typeof w;
  let conversation: string;
  beforeAll(async () => {
    await f.start(2);
    w = await f.seed(0);
    other = await f.seed(1);
    const sent = await f.send(w.applicationId, await f.actor(w, w.ownerUser));
    conversation = (
      await f.db.prisma.applicationMessage.findUniqueOrThrow({
        where: { id: sent.id },
      })
    ).conversationId;
    await f.db.pool.query(
      `INSERT INTO application_messages(id,conversation_id,sequence,sender_type,body)
       VALUES($1,$2,2,'applicant','Unread applicant')`,
      [randomUUID(), conversation],
    );
    await f.db.pool.query(
      'ALTER TABLE application_messages DISABLE TRIGGER USER',
    );
    try {
      await f.db.pool.query(
        `INSERT INTO application_messages(id,conversation_id,sequence,sender_type,body,read_at)
         VALUES($1,$2,3,'applicant','Historical acknowledgement',clock_timestamp())`,
        [randomUUID(), conversation],
      );
    } finally {
      await f.db.pool.query(
        'ALTER TABLE application_messages ENABLE TRIGGER USER',
      );
    }
    await worker.start();
  });
  afterAll(async () => {
    try {
      await worker.stop();
    } finally {
      await f.stop();
    }
  });
  function stamp(c: PoolClient, membership = w.owner, user = w.ownerUser) {
    return c.query(
      "SELECT set_config('app.member_actor_snapshot',build_member_actor_snapshot($1,$2,$3)::text,true),set_config('app.member_actor_xid',pg_current_xact_id()::text,true)",
      [w.id, membership, user],
    );
  }

  it('requires FORCE RLS, restricted grants and no document-worker access', async () => {
    await expect(
      assertMessagingRuntime(f.db.applicationRuntime),
    ).resolves.toBeUndefined();
    const protection = await f.db.pool.query(
      `SELECT relrowsecurity,relforcerowsecurity,pg_get_userbyid(relowner) AS owner
       FROM pg_class WHERE oid='conversation_member_read_states'::regclass`,
    );
    expect(protection.rows).toEqual([
      {
        relrowsecurity: true,
        relforcerowsecurity: true,
        owner: 'renyqo_workspace_owner',
      },
    ]);
    const login = new Pool({
      connectionString: worker.url,
      options: `-c search_path=${f.db.schema}`,
    });
    try {
      await expect(
        login.query('SELECT * FROM conversation_member_read_states'),
      ).rejects.toMatchObject({ code: '42501' });
    } finally {
      await login.end();
    }
  });

  it('hides cursors without a tenant and under the wrong tenant', async () => {
    await f.db.applicationSql(w.id, async (c) => {
      await stamp(c);
      await c.query(
        `INSERT INTO conversation_member_read_states(conversation_id,membership_id,through_sequence)
         VALUES($1,$2,2)`,
        [conversation, w.owner],
      );
    });
    expect(
      await f.db.applicationRuntime.conversationMemberReadState.findMany(),
    ).toEqual([]);
    for (const tenant of [null, other.id])
      await f.db.applicationSql(tenant, async (c) => {
        expect(
          (
            await c.query(
              'SELECT membership_id FROM conversation_member_read_states WHERE conversation_id=$1',
              [conversation],
            )
          ).rows,
        ).toEqual([]);
      });
  });

  it('rejects runtime insertion of agency-acknowledged applicant messages', async () => {
    await expect(
      f.db.applicationSql(w.id, async (c) =>
        c.query(
          `INSERT INTO application_messages(id,conversation_id,sequence,sender_type,body,read_at)
           VALUES($1,$2,4,'applicant','Forged acknowledgement',clock_timestamp())`,
          [randomUUID(), conversation],
        ),
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      f.db.applicationSql(w.id, async (c) =>
        c.query(
          `INSERT INTO application_messages(id,conversation_id,sequence,sender_type,body,read_at,created_at)
           VALUES($1,$2,4,'applicant','Forged timestamp',now()-interval '1 year',now()-interval '1 year')`,
          [randomUUID(), conversation],
        ),
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('rejects cross-tenant cursors, regression, forged snapshots and historical reader invention', async () => {
    await expect(
      f.db.applicationSql(w.id, async (c) => {
        await stamp(c, other.owner, other.ownerUser);
        return c.query(
          `INSERT INTO conversation_member_read_states(conversation_id,membership_id,through_sequence)
           VALUES($1,$2,2)`,
          [conversation, other.owner],
        );
      }),
    ).rejects.toThrow();
    await expect(
      f.db.applicationSql(w.id, async (c) => {
        await stamp(c);
        return c.query(
          `UPDATE conversation_member_read_states SET through_sequence=1
           WHERE conversation_id=$1 AND membership_id=$2`,
          [conversation, w.owner],
        );
      }),
    ).rejects.toThrow();
    await expect(
      f.db.applicationSql(w.id, async (c) => {
        await stamp(c);
        return c.query(
          `INSERT INTO conversation_member_read_states(conversation_id,membership_id,through_sequence,actor_snapshot)
           VALUES($1,$2,3,'{}'::jsonb)`,
          [conversation, w.agents[0].id],
        );
      }),
    ).rejects.toThrow();
    await expect(
      f.db.applicationSql(w.id, async (c) => {
        await stamp(c);
        return c.query(
          `UPDATE application_messages SET first_reader_membership_id=$2
           WHERE conversation_id=$1 AND sequence=3`,
          [conversation, w.owner],
        );
      }),
    ).rejects.toThrow();
    const historical = await f.db.pool.query(
      `SELECT first_reader_membership_id FROM application_messages
       WHERE conversation_id=$1 AND sequence=3`,
      [conversation],
    );
    expect(historical.rows).toEqual([{ first_reader_membership_id: null }]);
  });

  it('uses the applicant sequence index for a personal-review range', async () => {
    await f.db.applicationSql(w.id, async (c) => {
      await c.query('SET LOCAL enable_seqscan=off');
      const plan = await c.query(
        `EXPLAIN (FORMAT JSON)
         SELECT count(*) FROM application_messages
         WHERE conversation_id=$1 AND sender_type='applicant'
           AND read_at IS NOT NULL AND sequence>0`,
        [conversation],
      );
      expect(JSON.stringify(plan.rows)).toContain('Index');
    });
  });

  it('rejects forged transaction presentation atomically and supplies database read time', async () => {
    await f.db.pool.query(
      `INSERT INTO application_messages(id,conversation_id,sequence,sender_type,body)
       VALUES(gen_random_uuid(),$1,4,'applicant','Protected batch')`,
      [conversation],
    );
    await expect(
      f.db.applicationSql(w.id, async (c) => {
        await stamp(c);
        await c.query(
          `SELECT set_config('app.member_actor_snapshot',
            jsonb_set(current_setting('app.member_actor_snapshot')::jsonb,
              '{actorDisplayNameAtTime}','"Forged name"')::text,true)`,
        );
        await c.query(
          `UPDATE application_messages SET read_at=now(),first_reader_membership_id=$2
           WHERE conversation_id=$1 AND sequence IN(2,4)`,
          [conversation, w.owner],
        );
      }),
    ).rejects.toMatchObject({ code: '23514' });
    expect(
      await f.db.prisma.applicationMessage.count({
        where: {
          conversationId: conversation,
          sequence: { in: [2, 4] },
          readAt: { not: null },
        },
      }),
    ).toBe(0);
    await f.db.applicationSql(w.id, async (c) => {
      await stamp(c);
      const { rows } = await c.query<{ server_time: boolean }>(
        `UPDATE application_messages SET read_at='1900-01-01',first_reader_membership_id=$2
         WHERE conversation_id=$1 AND sequence=4
         RETURNING read_at>=transaction_timestamp()-interval '1 millisecond'
           AND read_at<=clock_timestamp()+interval '1 millisecond' AS server_time`,
        [conversation, w.owner],
      );
      expect(rows).toEqual([{ server_time: true }]);
    });
  });
});
