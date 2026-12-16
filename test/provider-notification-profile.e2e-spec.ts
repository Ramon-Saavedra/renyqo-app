import { ProviderRealtimeFixture } from './provider-realtime.fixture';

jest.setTimeout(90000);
describe('Provider notifications during unscoped profile revalidation', () => {
  const t = new ProviderRealtimeFixture();
  beforeAll(() => t.start());
  afterAll(() => t.close());
  const path = '/api/v1/me/notifications';
  it('preserves canonical team recipients during unscoped Applicant profile revalidation', async () => {
    const f = t.f;
    const a = await t.application();
    const waiting = await t.applicant();
    for (const applicantId of [a.applicant.userId, waiting.userId])
      await f.db.prisma.applicantProfile.create({
        data: {
          applicantId,
          introduction: 'Synthetic eligibility regression',
          householdNetIncome: 5000,
          adultsCount: 1,
          childrenCount: 0,
          peopleCount: 1,
          hasPets: false,
          isSmoker: false,
          schufaAvailable: true,
          incomeProofAvailable: true,
        },
      });
    const queued = await f.db.prisma.application.create({
      data: {
        applicantId: waiting.userId,
        listingId: a.listingId,
        status: 'WAITING',
      },
    });
    await f.db.applicationSql(f.w.id, async (c) => {
      await c.query('SELECT lock_workspace_ownership_revision($1,1)', [f.w.id]);
      return c.query(
        'UPDATE listings SET minimum_household_net_income=2000 WHERE id=$1',
        [a.listingId],
      );
    });
    await a.applicant.client
      .patch('/api/v1/applicant/profile')
      .send({ householdNetIncome: 100 })
      .expect(200);
    const rows = await f.db.prisma.notification.findMany({
      where: {
        applicationId: queued.id,
        type: 'APPLICATION_PROMOTED_TO_ACTIVE',
      },
    });
    expect(rows.filter((r) => r.recipientSide === 'PROVIDER')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          recipientId: f.w.ownerUser,
          recipientMembershipId: f.w.owner,
          workspaceId: f.w.id,
        }),
        expect.objectContaining({
          recipientId: f.w.agents[0].userId,
          recipientMembershipId: f.w.agents[0].id,
          workspaceId: f.w.id,
        }),
      ]),
    );
    expect(rows.filter((r) => r.recipientSide === 'PROVIDER')).toHaveLength(2);
    expect(rows.filter((r) => r.recipientSide === 'APPLICANT')).toEqual([
      expect.objectContaining({
        recipientId: waiting.userId,
        recipientMembershipId: null,
        workspaceId: null,
      }),
    ]);
    const inbox = await a.applicant.client.get(path).expect(200);
    expect(JSON.stringify(inbox.body)).not.toMatch(
      /membershipId|workspaceId|displayName|colorId/,
    );
    // Same observation is idempotent and keeps recipient/source uniqueness.
    await a.applicant.client
      .patch('/api/v1/applicant/profile')
      .send({ householdNetIncome: 100 })
      .expect(200);
    expect(
      await f.db.prisma.notification.count({
        where: {
          applicationId: queued.id,
          type: 'APPLICATION_PROMOTED_TO_ACTIVE',
        },
      }),
    ).toBe(3);
  });
});
