import { randomUUID } from 'node:crypto';
import { ProviderRealtimeFixture } from './provider-realtime.fixture';
import { connected, disconnected, quietPeriod } from './realtime-test-app';
import { waitForDomainEvents } from './e2e-realtime-sync';
import { RealtimeOutboxPublisher } from '../src/realtime/realtime-outbox.publisher';

jest.setTimeout(90000);
describe('Provider member-bound realtime over authenticated transport', () => {
  const t = new ProviderRealtimeFixture();
  beforeAll(() => t.start());
  afterAll(() => t.close());

  it('binds database resolution to persisted source relations and restores bounded socket scope', async () => {
    const f = t.f,
      a = await t.application();
    const event = await t.publish(a.applicationId, a.conversationId);
    await f.db.applicationSql(f.w.id, async (c) => {
      const resolve = (applicationId: string, conversationId: string) =>
        c.query('SELECT * FROM resolve_provider_delivery($1,$2,$3,$4)', [
          applicationId,
          event.eventId,
          event.type,
          conversationId,
        ]);
      expect((await resolve(randomUUID(), a.conversationId)).rows).toEqual([]);
      expect((await resolve(a.applicationId, randomUUID())).rows).toEqual([]);
      const members = await resolve(a.applicationId, a.conversationId);
      expect(
        members.rows
          .map((r: { membershipId: string }) => r.membershipId)
          .sort(),
      ).toEqual([f.w.owner, f.w.agents[0].id].sort());
      const before = await c.query<{ scope: string | null }>(
        "SELECT current_setting('app.provider_socket_bindings',true) AS scope",
      );
      const socketFacts = await c.query<Record<string, unknown>>(
        'SELECT * FROM resolve_provider_socket_memberships($1::jsonb)',
        [JSON.stringify([{ userId: f.w.ownerUser, workspaceId: f.w.id }])],
      );
      expect(socketFacts.rows).toHaveLength(1);
      for (const privateField of ['displayName', 'colorId', 'email'])
        expect(socketFacts.rows[0]).not.toHaveProperty(privateField);
      const after = await c.query<{ scope: string | null }>(
        "SELECT current_setting('app.provider_socket_bindings',true) AS scope",
      );
      expect(after.rows[0].scope || '').toBe(before.rows[0].scope || '');
    });
    await expect(
      f.db.applicationSql(f.w.id, (c) =>
        c.query(
          'SELECT * FROM resolve_provider_socket_memberships($1::jsonb)',
          [
            JSON.stringify(
              Array.from({ length: 201 }, () => ({
                userId: f.w.ownerUser,
                workspaceId: f.w.id,
              })),
            ),
          ],
        ),
      ),
    ).rejects.toThrow('Invalid bounded socket scope query');
  });

  it('fans out to OWNER and responsible AGENT sessions, excludes other scopes, and preserves Applicant privacy', async () => {
    const f = t.f,
      a = await t.application();
    const owner = await t.login(f.w.ownerUser),
      agent = await t.login(f.w.agents[0].userId),
      other = await t.login(f.w.agents[1].userId);
    const sockets = await Promise.all([
      t.connect(owner.cookie, f.w.id),
      t.connect(agent.cookie, f.w.id),
      t.connect(agent.cookie, f.w.id),
    ]);
    const denied = await t.connect(other.cookie, f.w.id),
      applicant = await t.connect(a.applicant.cookie);
    const deniedEvents: unknown[] = [];
    denied.on('domain-event', (e) => deniedEvents.push(e));
    const waits = sockets.map((s) => waitForDomainEvents(s, 2)),
      own = waitForDomainEvents(applicant, 2);
    const event = await t.publish(a.applicationId, a.conversationId);
    await f.app.get(RealtimeOutboxPublisher).publish(event);
    for (const rows of await Promise.all(waits)) {
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({
        eventId: event.eventId,
        workspaceId: f.w.id,
        applicationId: a.applicationId,
      });
      expect(JSON.stringify(rows)).not.toMatch(
        /body|displayName|colorId|senderSnapshot|firstReaderSnapshot/,
      );
    }
    for (const row of await own) {
      expect(row).not.toHaveProperty('workspaceId');
      expect(row).not.toHaveProperty('membershipId');
    }
    await quietPeriod();
    expect(deniedEvents).toEqual([]);
    await expect(
      connected(t.socket(agent.cookie, randomUUID())),
    ).rejects.toThrow();
    await expect(connected(t.socket(agent.cookie))).rejects.toThrow();
    for (const s of [...sockets, denied, applicant]) s.disconnect();
  });

  it('targets personal progress only to that membership without leaking it to Applicant or colleagues', async () => {
    const f = t.f,
      a = await t.application();
    const owner = await t.login(f.w.ownerUser),
      agent = await t.login(f.w.agents[0].userId);
    const os = await t.connect(owner.cookie, f.w.id),
      s1 = await t.connect(agent.cookie, f.w.id),
      s2 = await t.connect(agent.cookie, f.w.id),
      aps = await t.connect(a.applicant.cookie);
    const others: unknown[] = [];
    os.on('domain-event', (e) => others.push(e));
    aps.on('domain-event', (e) => others.push(e));
    const waits = [waitForDomainEvents(s1, 1), waitForDomainEvents(s2, 1)];
    await t.publish(
      a.applicationId,
      a.conversationId,
      'conversation.member-review.changed',
      { membershipId: f.w.agents[0].id, throughSequence: 9 },
    );
    for (const r of await Promise.all(waits))
      expect(r[0]).toMatchObject({
        type: 'conversation.member-review.changed',
        membershipId: f.w.agents[0].id,
        payload: { membershipId: f.w.agents[0].id, throughSequence: 9 },
      });
    await quietPeriod();
    expect(others).toEqual([]);
    for (const s of [os, s1, s2, aps]) s.disconnect();
  });

  it('rejects stale membership bindings, stops delivery on suspension and reauthenticates on reconnect', async () => {
    const f = t.f,
      a = await t.application(),
      agent = await t.login(f.w.agents[0].userId);
    const s = await t.connect(agent.cookie, f.w.id);
    const revoked = disconnected(s);
    await f.db.applicationSql(f.w.id, async (c) => {
      await c.query('SELECT lock_workspace_ownership_revision($1,1)', [f.w.id]);
      await c.query(
        "UPDATE workspace_memberships SET status='SUSPENDED' WHERE id=$1",
        [f.w.agents[0].id],
      );
    });
    await revoked;
    expect(s.connected).toBe(false);
    await expect(connected(t.socket(agent.cookie, f.w.id))).rejects.toThrow();
    await f.db.applicationSql(f.w.id, async (c) => {
      await c.query('SELECT lock_workspace_ownership_revision($1,1)', [f.w.id]);
      await c.query(
        "UPDATE workspace_memberships SET status='ACTIVE' WHERE id=$1",
        [f.w.agents[0].id],
      );
    });
    const fresh = await t.connect(agent.cookie, f.w.id);
    const received = waitForDomainEvents(fresh, 1);
    await t.publish(a.applicationId, a.conversationId);
    await received;
    await agent.client
      .get(
        `/api/v1/provider/applications/${a.applicationId}/conversation/summary`,
      )
      .set('x-workspace-id', f.w.id)
      .expect(200);
    await agent.client.post('/api/v1/auth/logout').expect(200);
    await disconnected(fresh);
  });
});
