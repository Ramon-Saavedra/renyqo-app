import { randomUUID } from 'node:crypto';
import * as bcrypt from 'bcrypt';
import { io, type Socket } from 'socket.io-client';
import { InvitationFixture } from './provider-invitations.fixture';
import { connected } from './realtime-test-app';
import { RealtimeOutboxPublisher } from '../src/realtime/realtime-outbox.publisher';
import type { OutboxPublishEvent } from '../src/outbox/outbox-publisher';
import type { Prisma } from '../src/generated/prisma/client';

/** Existing restricted runtime + real Passport login and actual socket transport. */
export class ProviderRealtimeFixture {
  readonly f = new InvitationFixture();
  readonly sockets: Socket[] = [];
  private passwordHash!: string;
  url!: string;
  async start() {
    await this.f.start({
      REALTIME_ENABLED: 'true',
      FRONTEND_URL: 'http://localhost:3001',
      REALTIME_SESSION_RECHECK_INTERVAL_MS: '50',
      REALTIME_HANDSHAKES_PER_IP_PER_MINUTE: '1000',
      REALTIME_MAX_CONNECTIONS_PER_SESSION: '5',
    });
    // Domain-only workspace fixtures intentionally omit the legacy global role.
    // Transport tests need real Provider identities, not Applicant sessions that
    // happen to own a synthetic workspace membership.
    await this.f.db.prisma.user.updateMany({
      where: {
        id: {
          in: [this.f.w.ownerUser, ...this.f.w.agents.map((m) => m.userId)],
        },
      },
      data: { role: 'PROVIDER' },
    });
    await this.f.app.listen(0, '127.0.0.1');
    this.url = await this.f.app.getUrl();
    this.passwordHash = await bcrypt.hash('StrongPass123', 12);
  }
  async login(userId: string) {
    const user = await this.f.db.prisma.user.update({
      where: { id: userId },
      data: { passwordHash: this.passwordHash },
    });
    const client = this.f.client();
    const r = await client
      .post('/api/v1/auth/login')
      .send({ email: user.email, password: 'StrongPass123' })
      .expect(200);
    const cookies = r.headers['set-cookie'] as unknown as string[];
    const cookie = cookies.map((v) => v.split(';')[0]).join('; ');
    return { userId, client, cookie };
  }
  async applicant() {
    const client = this.f.client();
    const r = await client
      .post('/api/v1/auth/register')
      .send({
        email: `${randomUUID()}@delivery.test`,
        name: 'Applicant',
        password: 'StrongPass123',
        role: 'applicant',
        acceptedTerms: true,
        acceptedPrivacy: true,
      })
      .expect(201);
    return this.login((r.body as { id: string }).id);
  }
  socket(cookie: string, workspaceId?: string) {
    const s = io(this.url + '/realtime', {
      transports: ['websocket'],
      reconnection: false,
      autoConnect: false,
      auth: workspaceId ? { workspaceId } : {},
      extraHeaders: { Cookie: cookie, Origin: 'http://localhost:3001' },
    });
    this.sockets.push(s);
    return s;
  }
  async connect(cookie: string, workspaceId?: string) {
    const s = this.socket(cookie, workspaceId);
    await connected(s);
    return s;
  }
  async application(responsible = this.f.w.agents[0].id) {
    const applicant = await this.applicant();
    const listingId = await this.f.db.listing(
      this.f.w.id,
      this.f.w.owner,
      responsible,
    );
    await this.f.db.applicationSql(this.f.w.id, async (c) => {
      await c.query('SELECT lock_workspace_ownership_revision($1,1)', [
        this.f.w.id,
      ]);
      await c.query(
        "UPDATE listings SET status='published',published_at=clock_timestamp() WHERE id=$1",
        [listingId],
      );
    });
    const application = await this.f.db.prisma.application.create({
      data: {
        listingId,
        applicantId: applicant.userId,
        status: 'ACTIVE',
        activeAt: new Date(),
      },
    });
    const conversation = await this.f.db.prisma.applicationConversation.create({
      data: { applicationId: application.id },
    });
    return {
      applicant,
      listingId,
      applicationId: application.id,
      conversationId: conversation.id,
    };
  }
  async publish(
    applicationId: string,
    conversationId: string,
    type = 'conversation.message.created',
    payload: Prisma.InputJsonValue = {
      messageId: randomUUID(),
      messageSequence: 1,
    },
  ) {
    const row = await this.f.db.prisma.outboxEvent.create({
      data: {
        type,
        applicationId,
        conversationId,
        payload,
        occurredAt: new Date(),
      },
    });
    const event: OutboxPublishEvent = {
      eventId: row.id,
      type,
      schemaVersion: 1,
      applicationId,
      conversationId,
      occurredAt: row.occurredAt,
      payload,
    };
    await this.f.app.get(RealtimeOutboxPublisher).publish(event);
    return event;
  }
  async close() {
    for (const s of this.sockets) {
      s.removeAllListeners();
      s.disconnect();
    }
    await this.f.stop();
  }
}
