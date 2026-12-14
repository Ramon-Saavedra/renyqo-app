import { ProviderRealtimeFixture } from './provider-realtime.fixture';

jest.setTimeout(90000);
describe('Provider realtime producers preserve real HTTP D1/D2 state', () => {
  const t = new ProviderRealtimeFixture();
  beforeAll(() => t.start());
  afterAll(() => t.close());
  it('separates shared acknowledgement from individual cursor progress and retains first-reader evidence', async () => {
    const f = t.f,
      a = await t.application(),
      owner = await t.login(f.w.ownerUser),
      agent = await t.login(f.w.agents[0].userId);
    const provider = `/api/v1/provider/applications/${a.applicationId}/conversation`,
      applicant = `/api/v1/applicant/applications/${a.applicationId}/conversation`;
    await owner.client
      .post(provider + '/messages')
      .set('x-workspace-id', f.w.id)
      .send({ body: 'Welcome from the agency' })
      .expect(201);
    await owner.client
      .patch(provider + '/applicant-replies')
      .set('x-workspace-id', f.w.id)
      .send({ applicantRepliesEnabled: true })
      .expect(200);
    await a.applicant.client
      .post(applicant + '/messages')
      .send({ body: 'Applicant response' })
      .expect(201);
    const before = await agent.client
      .get(provider + '/summary')
      .set('x-workspace-id', f.w.id)
      .expect(200);
    expect(before.body).toMatchObject({
      unreadCount: 1,
      pendingPersonalReviewCount: 0,
    });
    await owner.client
      .patch(provider + '/read')
      .set('x-workspace-id', f.w.id)
      .send({ throughSequence: 2 })
      .expect(200);
    const own = await owner.client
      .get(provider + '/summary')
      .set('x-workspace-id', f.w.id)
      .expect(200);
    const colleague = await agent.client
      .get(provider + '/summary')
      .set('x-workspace-id', f.w.id)
      .expect(200);
    expect(own.body).toMatchObject({
      unreadCount: 0,
      pendingPersonalReviewCount: 0,
    });
    expect(colleague.body).toMatchObject({
      unreadCount: 0,
      pendingPersonalReviewCount: 1,
    });
    const sharedBefore = await f.db.prisma.outboxEvent.count({
      where: {
        applicationId: a.applicationId,
        type: 'conversation.read.advanced',
      },
    });
    await agent.client
      .patch(provider + '/read')
      .set('x-workspace-id', f.w.id)
      .send({ throughSequence: 2 })
      .expect(200);
    expect(
      await f.db.prisma.outboxEvent.count({
        where: {
          applicationId: a.applicationId,
          type: 'conversation.read.advanced',
        },
      }),
    ).toBe(sharedBefore);
    const personalBefore = await f.db.prisma.outboxEvent.count({
      where: {
        applicationId: a.applicationId,
        type: 'conversation.member-review.changed',
      },
    });
    expect(personalBefore).toBe(2);
    await agent.client
      .patch(provider + '/read')
      .set('x-workspace-id', f.w.id)
      .send({ throughSequence: 1 })
      .expect(200);
    expect(
      await f.db.prisma.outboxEvent.count({
        where: {
          applicationId: a.applicationId,
          type: 'conversation.member-review.changed',
        },
      }),
    ).toBe(personalBefore);
    const message = await f.db.prisma.applicationMessage.findFirstOrThrow({
      where: { conversationId: a.conversationId, senderType: 'APPLICANT' },
    });
    expect(message.firstReaderMembershipId).toBe(f.w.owner);
    const snapshot = JSON.stringify(message.firstReaderSnapshot);
    await a.applicant.client
      .post(applicant + '/messages')
      .send({ body: 'Concurrent acknowledgement' })
      .expect(201);
    await Promise.all([
      owner.client
        .patch(provider + '/read')
        .set('x-workspace-id', f.w.id)
        .send({ throughSequence: 3 })
        .expect(200),
      agent.client
        .patch(provider + '/read')
        .set('x-workspace-id', f.w.id)
        .send({ throughSequence: 3 })
        .expect(200),
    ]);
    const retained = await f.db.prisma.applicationMessage.findUniqueOrThrow({
      where: { id: message.id },
    });
    expect(JSON.stringify(retained.firstReaderSnapshot)).toBe(snapshot);
    const privateRows = await a.applicant.client.get(applicant).expect(200);
    expect(JSON.stringify(privateRows.body)).not.toMatch(
      /membershipId|MembershipId|actorColor|senderSnapshot|firstReader|pendingPersonalReviewCount/,
    );
    expect(
      await f.db.prisma.notification.count({
        where: { applicationId: a.applicationId },
      }),
    ).toBe(0);
  });
});
