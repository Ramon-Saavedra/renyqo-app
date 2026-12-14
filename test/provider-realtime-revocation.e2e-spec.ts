import { randomUUID } from 'node:crypto';
import { ProviderRealtimeFixture } from './provider-realtime.fixture';
import { disconnected, quietPeriod } from './realtime-test-app';
import { waitForDomainEvents } from './e2e-realtime-sync';
import { ProviderRecipientResolver } from '../src/provider-delivery/provider-recipient-resolver';

jest.setTimeout(90000);
describe('Current Provider authority across routing races and workspace changes', () => {
  const t = new ProviderRealtimeFixture();
  beforeAll(() => t.start());
  afterAll(() => t.close());

  it('does not deliver through an old resource assignment even if it changes after initial routing', async () => {
    const f = t.f,
      a = await t.application(),
      owner = await t.login(f.w.ownerUser),
      old = await t.login(f.w.agents[0].userId),
      next = await t.login(f.w.agents[1].userId);
    const os = await t.connect(old.cookie, f.w.id),
      ns = await t.connect(next.cookie, f.w.id),
      oldEvents: unknown[] = [];
    os.on('domain-event', (e) => oldEvents.push(e));
    const resolver = f.app.get(ProviderRecipientResolver),
      original = resolver.resolve.bind(resolver);
    let changed = false;
    const spy = jest
      .spyOn(resolver, 'resolve')
      .mockImplementation(async (...args) => {
        const rows = await original(...args);
        if (
          !changed &&
          args[1].applicationId === a.applicationId &&
          args[1].type === 'conversation.message.created'
        ) {
          changed = true;
          const listing = await f.db.applicationSql(f.w.id, (c) =>
            c.query<{ revision: number }>(
              'SELECT revision FROM listings WHERE id=$1',
              [a.listingId],
            ),
          );
          await owner.client
            .patch(`/api/v1/provider/listings/${a.listingId}/responsibility`)
            .set('x-workspace-id', f.w.id)
            .send({
              targetMembershipId: f.w.agents[1].id,
              expectedListingRevision: listing.rows[0].revision,
              commandId: randomUUID(),
            })
            .expect(200);
        }
        return rows;
      });
    try {
      await t.publish(a.applicationId, a.conversationId);
    } finally {
      spy.mockRestore();
    }
    await quietPeriod();
    expect(changed).toBe(true);
    expect(oldEvents).toEqual([]);
    await old.client
      .get(
        `/api/v1/provider/applications/${a.applicationId}/conversation/summary`,
      )
      .set('x-workspace-id', f.w.id)
      .expect(404);
    const delivered = waitForDomainEvents(ns, 1);
    await t.publish(a.applicationId, a.conversationId);
    await delivered;
    expect(oldEvents).toEqual([]);
    os.disconnect();
    ns.disconnect();
  });

  it('binds two sessions of the same global user to independently authorized workspaces', async () => {
    const f = t.f,
      owner = await t.login(f.w.ownerUser),
      a = await t.application();
    const second = await f.db.workspaceFor(f.w.ownerUser),
      listing = await f.db.listing(second.id, second.owner);
    const app = await f.db.prisma.application.create({
      data: {
        listingId: listing,
        applicantId: a.applicant.userId,
        status: 'ACTIVE',
        activeAt: new Date(),
      },
    });
    const conversation = await f.db.prisma.applicationConversation.create({
      data: { applicationId: app.id },
    });
    const s1 = await t.connect(owner.cookie, f.w.id),
      s2 = await t.connect(owner.cookie, second.id),
      old: unknown[] = [];
    s1.on('domain-event', (e) => old.push(e));
    const delivered = waitForDomainEvents(s2, 1);
    await t.publish(app.id, conversation.id);
    expect((await delivered)[0]).toMatchObject({
      workspaceId: second.id,
      membershipId: second.owner,
    });
    await quietPeriod();
    expect(old).toEqual([]);
    s1.disconnect();
    s2.disconnect();
    const switched = await t.connect(owner.cookie, second.id),
      fresh = waitForDomainEvents(switched, 1);
    await t.publish(app.id, conversation.id);
    await fresh;
    switched.disconnect();
  });

  it('disconnects a removed member and rejects further handshakes without deleting historical evidence', async () => {
    const f = t.f,
      owner = await t.login(f.w.ownerUser),
      account = await f.account();
    await f.verify(account);
    await f.invite(owner.client, account.email);
    await account.client
      .post('/api/v1/workspace-invitations/accept')
      .send({
        token: f.secret(account.email, 'invitation'),
        commandId: randomUUID(),
      })
      .expect(200);
    const member = await f.db.prisma.workspaceMembership.findUniqueOrThrow({
      where: {
        workspaceId_userId: { workspaceId: f.w.id, userId: account.id },
      },
    });
    const login = await t.login(account.id),
      socket = await t.connect(login.cookie, f.w.id),
      removed = disconnected(socket);
    await f.db.applicationSql(f.w.id, async (c) => {
      await c.query('SELECT lock_workspace_ownership_revision($1,1)', [f.w.id]);
      await c.query(
        "UPDATE workspace_memberships SET status='REMOVED' WHERE id=$1",
        [member.id],
      );
    });
    await removed;
    expect(socket.connected).toBe(false);
    const denied = t.socket(login.cookie, f.w.id);
    await expect(
      new Promise<void>((resolve, reject) => {
        denied.once('connect', resolve);
        denied.once('connect_error', reject);
        denied.connect();
      }),
    ).rejects.toThrow();
    expect(
      (
        await f.db.prisma.workspaceMembership.findUniqueOrThrow({
          where: { id: member.id },
        })
      ).status,
    ).toBe('REMOVED');
  });
});
