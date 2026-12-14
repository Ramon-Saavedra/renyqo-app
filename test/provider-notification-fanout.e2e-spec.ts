import { randomUUID } from 'node:crypto';
import { ProviderRealtimeFixture } from './provider-realtime.fixture';
import { waitForDomainEvents } from './e2e-realtime-sync';
import { RealtimeOutboxPublisher } from '../src/realtime/realtime-outbox.publisher';
import { ProviderNotificationScope } from '../src/notifications/provider-notification-scope';

type Inbox = {
  unreadCount: number;
  items: { id: string; target: { applicationId: string } }[];
};

jest.setTimeout(90000);
describe('Provider notification HTTP ownership and current resource visibility', () => {
  const t = new ProviderRealtimeFixture();
  beforeAll(() => t.start());
  afterAll(() => t.close());
  const path = '/api/v1/me/notifications';
  it('creates colleague notifications, excludes only the actor, and scopes list/count/read', async () => {
    const f = t.f,
      a = await t.application(),
      owner = await t.login(f.w.ownerUser),
      agent = await t.login(f.w.agents[0].userId),
      other = await t.login(f.w.agents[1].userId);
    await owner.client
      .patch(`/api/v1/provider/applications/${a.applicationId}/reject`)
      .set('x-workspace-id', f.w.id)
      .expect(200);
    const rows = await f.db.prisma.notification.findMany({
      where: { applicationId: a.applicationId },
    });
    expect(rows.filter((r) => r.recipientSide === 'PROVIDER')).toEqual([
      expect.objectContaining({
        recipientId: agent.userId,
        recipientMembershipId: f.w.agents[0].id,
        workspaceId: f.w.id,
      }),
    ]);
    expect(rows.some((r) => r.recipientId === owner.userId)).toBe(false);
    const listed = await agent.client
      .get(path)
      .set('x-workspace-id', f.w.id)
      .expect(200);
    expect(listed.body).toMatchObject({
      unreadCount: 1,
      items: [
        {
          workspaceId: f.w.id,
          membershipId: f.w.agents[0].id,
          target: { applicationId: a.applicationId },
        },
      ],
    });
    const item = (listed.body as { items: { id: string }[] }).items[0];
    expect(JSON.stringify(listed.body)).not.toMatch(
      /actorSnapshot|displayName|colorId|senderSnapshot/,
    );
    await agent.client.get(path).expect(404);
    await agent.client
      .get(path)
      .set('x-workspace-id', randomUUID())
      .expect(404);
    const otherList = await other.client
      .get(path)
      .set('x-workspace-id', f.w.id)
      .expect(200);
    expect(otherList.body).toMatchObject({ items: [], unreadCount: 0 });
    await other.client
      .post(`${path}/${item.id}/read`)
      .set('x-workspace-id', f.w.id)
      .expect(404);
    const socket = await t.connect(agent.cookie, f.w.id),
      changed = waitForDomainEvents(socket, 1);
    await agent.client
      .post(`${path}/${item.id}/read`)
      .set('x-workspace-id', f.w.id)
      .expect(200);
    const event = await f.db.prisma.outboxEvent.findFirstOrThrow({
      where: { type: 'notifications.changed', userId: agent.userId },
      orderBy: { createdAt: 'desc' },
    });
    const publisher = f.app.get(RealtimeOutboxPublisher);
    await publisher.publish({
      eventId: event.id,
      type: event.type,
      schemaVersion: 1,
      applicationId: null,
      conversationId: null,
      userId: agent.userId,
      occurredAt: event.occurredAt,
      payload: event.payload,
    });
    expect((await changed)[0]).toMatchObject({
      type: 'notifications.changed',
      workspaceId: f.w.id,
      membershipId: f.w.agents[0].id,
      payload: {},
    });
    const count = await agent.client
      .get(path + '/unread-count')
      .set('x-workspace-id', f.w.id)
      .expect(200);
    expect((count.body as Inbox).unreadCount).toBe(0);
    const applicant = await a.applicant.client.get(path).expect(200);
    expect((applicant.body as Inbox).items[0]).not.toHaveProperty(
      'workspaceId',
    );
    socket.disconnect();
  });

  it('rejects a response assembled before resource access is revoked', async () => {
    const f = t.f,
      a = await t.application(),
      owner = await t.login(f.w.ownerUser),
      agent = await t.login(f.w.agents[0].userId);
    await owner.client
      .patch(`/api/v1/provider/applications/${a.applicationId}/reject`)
      .set('x-workspace-id', f.w.id)
      .expect(200);
    const boundary = f.app.get(ProviderNotificationScope),
      original = boundary.assertResultScope.bind(boundary);
    const spy = jest
      .spyOn(boundary, 'assertResultScope')
      .mockImplementation(async (actor, refs) => {
        expect(refs.some((r) => r.applicationId === a.applicationId)).toBe(
          true,
        );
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
        return original(actor, refs);
      });
    try {
      await agent.client.get(path).set('x-workspace-id', f.w.id).expect(404);
    } finally {
      spy.mockRestore();
    }
  });

  it('keeps inbox history bound to its original recipient after reassignment', async () => {
    const f = t.f,
      a = await t.application(),
      owner = await t.login(f.w.ownerUser),
      agent = await t.login(f.w.agents[0].userId),
      next = await t.login(f.w.agents[1].userId);
    await a.applicant.client
      .delete(`/api/v1/applicant/applications/${a.applicationId}`)
      .expect(200);
    const before = await agent.client
      .get(path)
      .set('x-workspace-id', f.w.id)
      .expect(200);
    const item = (
      before.body as {
        items: { id: string; target: { applicationId: string } }[];
      }
    ).items.find((r) => r.target.applicationId === a.applicationId)!;
    expect(item).toBeDefined();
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
    const hidden = await agent.client
      .get(path)
      .set('x-workspace-id', f.w.id)
      .expect(200);
    expect((hidden.body as Inbox).items.some((r) => r.id === item.id)).toBe(
      false,
    );
    await agent.client
      .post(`${path}/${item.id}/read`)
      .set('x-workspace-id', f.w.id)
      .expect(404);
    const nextInbox = await next.client
      .get(path)
      .set('x-workspace-id', f.w.id)
      .expect(200);
    expect((nextInbox.body as Inbox).items.some((r) => r.id === item.id)).toBe(
      false,
    );
    const stored = await f.db.prisma.notification.findUniqueOrThrow({
      where: { id: item.id },
    });
    expect(stored.recipientMembershipId).toBe(f.w.agents[0].id);
    expect(stored.readAt).toBeNull();
  });
});
