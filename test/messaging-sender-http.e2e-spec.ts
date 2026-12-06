import { MessagingFixture } from './messaging.fixture';
import { ConversationSide } from '../src/generated/prisma/enums';
import { memberActorSnapshot } from '../src/member-presentation/actor-snapshot.contract';
import { ActorSnapshotCapture } from '../src/member-presentation/actor-snapshot.capture';
import { ApplicationActivityService } from '../src/applications/application-activity.service';
import { ConversationOutboxProducer } from '../src/outbox/conversation-outbox.producer';

jest.setTimeout(60000);
describe('Durable messaging sender through actual restricted API login', () => {
  const f = new MessagingFixture();
  let w: Awaited<ReturnType<MessagingFixture['seed']>>;
  beforeAll(async () => {
    await f.start(1);
    w = await f.seed(0);
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(() => f.stop());
  const path = () =>
    `/api/v1/provider/applications/${w.applicationId}/conversation`;

  it.each(['OWNER', 'AGENT'] as const)(
    'captures %s with canonical membership and V1 snapshot',
    async (role) => {
      const user = role === 'OWNER' ? w.ownerUser : w.agents[0].userId;
      const member = role === 'OWNER' ? w.owner : w.agents[0].id;
      const client = await f.login(user);
      const response = await client
        .post(path() + '/messages')
        .set('x-workspace-id', w.id)
        .send({ body: 'Attributed message' })
        .expect(201);
      const message = response.body as {
        id: string;
        sender: { state: string; snapshot: unknown };
      };
      expect(message.sender.state).toBe('CAPTURED');
      expect(memberActorSnapshot(message.sender.snapshot)).toMatchObject({
        actorMembershipId: member,
        actorWorkspaceId: w.id,
        actorUserId: user,
        actorRoleAtTime: role,
      });
      const row = await f.db.prisma.applicationMessage.findUniqueOrThrow({
        where: { id: message.id },
      });
      expect(row.senderMembershipId).toBe(member);
      expect(row.senderSnapshot).toEqual(message.sender.snapshot);
      const detail = await client
        .get(path())
        .set('x-workspace-id', w.id)
        .expect(200);
      expect(JSON.stringify(detail.body)).toContain('CAPTURED');
    },
  );

  it('rejects client supplied identities and enforces AGENT assignment/capabilities', async () => {
    const client = await f.login(w.agents[0].userId);
    await client
      .post(path() + '/messages')
      .set('x-workspace-id', w.id)
      .send({ body: 'forged', senderMembershipId: w.owner })
      .expect(400);
    const other = await f.login(w.agents[1].userId);
    await other.get(path()).set('x-workspace-id', w.id).expect(404);
    const restricted = f.restrictAgents([
      'APPLICATION_READ',
      'CONVERSATION_READ',
    ]);
    try {
      await client
        .post(path() + '/messages')
        .set('x-workspace-id', w.id)
        .send({ body: 'denied' })
        .expect(403);
    } finally {
      restricted.mockRestore();
    }
  });

  it('keeps external messages and lastMessage free of internal identity after profile changes', async () => {
    const actor = await f.actor(w, w.ownerUser);
    const sent = await f.send(w.applicationId, actor);
    await f.db.prisma.user.update({
      where: { id: w.ownerUser },
      data: { name: 'Renamed owner' },
    });
    const internal = await f.conversations.detail(
      w.applicationId,
      actor,
      ConversationSide.PROVIDER,
      { afterSequence: 0, limit: 100 },
    );
    expect(internal.messages.find((m) => m.id === sent.id)?.sender).toEqual(
      sent.sender,
    );
    const app = await f.db.prisma.application.findUniqueOrThrow({
      where: { id: w.applicationId },
    });
    const applicant = await f.db.session(app.applicantId);
    const external = await f.conversations.detail(
      w.applicationId,
      applicant,
      ConversationSide.APPLICANT,
      { afterSequence: 0, limit: 100 },
    );
    for (const key of [
      'senderMembershipId',
      'senderSnapshot',
      'actorMembershipId',
      'actorUserId',
      'actorDisplayNameAtTime',
      'actorRoleAtTime',
      'actorColorAtTime',
      'sender"',
    ])
      expect(JSON.stringify(external)).not.toContain(key);
  });

  it.each(['snapshot', 'activity', 'outbox'] as const)(
    'rolls back message/evidence when %s fails',
    async (kind) => {
      const before = await f.db.prisma.applicationMessage.count();
      const activities = await f.db.prisma.applicationActivity.count();
      const outbox = await f.db.prisma.outboxEvent.count();
      const fail = () =>
        Promise.reject(new Error('injected messaging failure'));
      if (kind === 'snapshot')
        jest
          .spyOn(f.app.get(ActorSnapshotCapture), 'capture')
          .mockImplementation(fail);
      if (kind === 'activity')
        jest
          .spyOn(
            f.app.get(ApplicationActivityService),
            'appendWithinTransaction',
          )
          .mockImplementation(fail);
      if (kind === 'outbox')
        jest
          .spyOn(f.app.get(ConversationOutboxProducer), 'messageCreated')
          .mockImplementation(fail);
      await expect(
        f.send(w.applicationId, await f.actor(w, w.ownerUser)),
      ).rejects.toThrow();
      expect(await f.db.prisma.applicationMessage.count()).toBe(before);
      expect(await f.db.prisma.applicationActivity.count()).toBe(activities);
      expect(await f.db.prisma.outboxEvent.count()).toBe(outbox);
    },
  );

  it('preserves sequence uniqueness under simultaneous member sends and current shared read state', async () => {
    const owner = await f.actor(w, w.ownerUser),
      agent = await f.actor(w, w.agents[0].userId);
    const sent = await Promise.all([
      f.send(w.applicationId, owner),
      f.send(w.applicationId, agent),
    ]);
    expect(new Set(sent.map((m) => m.sequence)).size).toBe(2);
    const app = await f.db.prisma.application.findUniqueOrThrow({
      where: { id: w.applicationId },
    });
    const authority = await f.db.session(app.applicantId);
    const result = await f.conversations.markRead(
      w.applicationId,
      authority,
      ConversationSide.APPLICANT,
      Math.max(...sent.map((m) => m.sequence)),
    );
    expect(result.markedCount).toBeGreaterThan(0);
    expect(
      (
        await f.conversations.markRead(
          w.applicationId,
          authority,
          ConversationSide.APPLICANT,
          Math.max(...sent.map((m) => m.sequence)),
        )
      ).markedCount,
    ).toBe(0);
  });
});
