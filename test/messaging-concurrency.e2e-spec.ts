import { randomUUID } from 'node:crypto';
import { MessagingFixture } from './messaging.fixture';
import { deferred } from './provider-authorization.fixture';
import { ApplicationMessageService } from '../src/application-conversation/application-message.service';
import { OwnerReassignment } from '../src/listing-assignments/owner-reassignment';

jest.setTimeout(60000);
describe('Messaging authority/assignment commit ordering', () => {
  const f = new MessagingFixture();
  let w: Awaited<ReturnType<MessagingFixture['seed']>>,
    index = 0;
  beforeAll(() => f.start(5));
  beforeEach(async () => {
    w = await f.seed(index++);
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(() => f.stop());
  async function reassign() {
    const listing = await f.db.prisma.listing.findUniqueOrThrow({
      where: { id: w.listingId },
    });
    return f.app.get(OwnerReassignment).run(await f.db.session(w.ownerUser), {
      workspaceId: w.id,
      listingId: w.listingId,
      targetMembershipId: w.agents[1].id,
      expectedListingRevision: listing.revision,
      commandId: randomUUID(),
    });
  }
  async function waitWriterBlocked(blocker: number) {
    const deadline = Date.now() + 1200;
    while (Date.now() < deadline) {
      const { rows } = await f.db.pool.query(
        'SELECT pid FROM pg_stat_activity WHERE usename=$1 AND $2=ANY(pg_blocking_pids(pid))',
        [f.db.applicationLogin, blocker],
      );
      if (rows.length) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('Expected actual blocked messaging writer');
  }
  it('lets a fenced send commit before reassignment and preserves its historical actor', async () => {
    const entered = deferred(),
      release = deferred();
    const service = f.app.get(ApplicationMessageService),
      original = service.appendWithinTransaction.bind(service);
    jest
      .spyOn(service, 'appendWithinTransaction')
      .mockImplementation(async (...args) => {
        entered.resolve();
        await release.promise;
        return original(...args);
      });
    const send = f.send(w.applicationId, await f.actor(w, w.agents[0].userId));
    await entered.promise;
    const moving = reassign();
    try {
      const deadline = Date.now() + 1200;
      let blocked = false;
      while (Date.now() < deadline) {
        const { rows } = await f.db.pool.query(
          'SELECT pid FROM pg_stat_activity WHERE usename=$1 AND cardinality(pg_blocking_pids(pid))>0',
          [f.db.applicationLogin],
        );
        if (rows.length) {
          blocked = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(blocked).toBe(true);
    } finally {
      release.resolve();
    }
    const sent = await send;
    await moving;
    expect(sent.sender?.snapshot?.actorMembershipId).toBe(w.agents[0].id);
    await expect(
      f.send(w.applicationId, await f.actor(w, w.agents[0].userId)),
    ).rejects.toThrow();
    expect(
      (await f.send(w.applicationId, await f.actor(w, w.agents[1].userId)))
        .sender?.snapshot?.actorMembershipId,
    ).toBe(w.agents[1].id);
  });
  it('denies a send after reassignment commits before its protected authority check', async () => {
    const actor = await f.actor(w, w.agents[0].userId);
    await reassign();
    await expect(f.send(w.applicationId, actor)).rejects.toThrow();
    expect(
      await f.db.prisma.applicationMessage.count({
        where: { conversation: { applicationId: w.applicationId } },
      }),
    ).toBe(0);
  });
  it('makes suspension wait for a fenced send, then denies subsequent sends', async () => {
    const actor = await f.actor(w, w.agents[0].userId),
      entered = deferred(),
      release = deferred();
    const service = f.app.get(ApplicationMessageService),
      original = service.appendWithinTransaction.bind(service);
    jest
      .spyOn(service, 'appendWithinTransaction')
      .mockImplementation(async (...args) => {
        entered.resolve();
        await release.promise;
        return original(...args);
      });
    const send = f.send(w.applicationId, actor);
    await entered.promise;
    const c = await f.db.pool.connect();
    try {
      await c.query('BEGIN');
      const pid = (
        await c.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      ).rows[0].pid;
      const suspension = (async () => {
        await f.db.lock(c, w.id);
        await c.query(
          "UPDATE workspace_memberships SET status='SUSPENDED' WHERE id=$1",
          [w.agents[0].id],
        );
        await c.query('COMMIT');
      })();
      try {
        await f.db.waitBlocked(pid);
      } finally {
        release.resolve();
      }
      expect((await send).sender?.snapshot?.actorMembershipId).toBe(
        w.agents[0].id,
      );
      await suspension;
      await expect(f.send(w.applicationId, actor)).rejects.toThrow();
    } finally {
      release.resolve();
      await c.query('ROLLBACK');
      c.release();
    }
  });
  it.each(['membership', 'authVersion'] as const)(
    'rejects a blocked send when %s revocation commits first',
    async (kind) => {
      const actor = await f.actor(w, w.agents[0].userId),
        c = await f.db.pool.connect();
      try {
        await c.query('BEGIN');
        const pid = (
          await c.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
        ).rows[0].pid;
        if (kind === 'membership') {
          await f.db.lock(c, w.id);
          await c.query(
            "UPDATE workspace_memberships SET status='SUSPENDED' WHERE id=$1",
            [w.agents[0].id],
          );
        } else
          await c.query(
            'UPDATE users SET auth_version=auth_version+1 WHERE id=$1',
            [w.agents[0].userId],
          );
        const result = f.send(w.applicationId, actor).then(
          () => false,
          () => true,
        );
        try {
          await waitWriterBlocked(pid);
        } finally {
          await c.query('COMMIT');
        }
        expect(await result).toBe(true);
        expect(
          await f.db.prisma.applicationMessage.count({
            where: { conversation: { applicationId: w.applicationId } },
          }),
        ).toBe(0);
      } finally {
        await c.query('ROLLBACK');
        c.release();
      }
    },
  );
});
