import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { InvitationFixture } from './provider-invitations.fixture';

jest.setTimeout(90000);

describe('Existing Provider resource identity HTTP contracts', () => {
  const f = new InvitationFixture();
  beforeAll(() => f.start());
  afterAll(() => f.stop());

  it('projects current responsibility without a directory, N+1 or expanded AGENT scope', async () => {
    const owner = await f.owner();
    const account = await f.account();
    await f.verify(account);
    await f.invite(owner, account.email);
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
    const own = await f.db.listing(f.w.id, f.w.owner, member.id);
    const other = await f.db.listing(f.w.id, f.w.owner, f.w.agents[0].id);
    const path = '/api/v1/provider/listings';
    const expected = {
      membershipId: member.id,
      workspaceId: f.w.id,
      displayName: 'Invited member',
      colorId: member.displayColor,
    };
    const detail = await account.client
      .get(`${path}/${own}`)
      .set('x-workspace-id', f.w.id)
      .expect(200);
    expect(detail.body).toMatchObject({
      responsibleMembershipId: member.id,
      responsibleMember: expected,
    });
    expect(
      Object.keys(
        (detail.body as { responsibleMember: object }).responsibleMember,
      ).sort(),
    ).toEqual(['colorId', 'displayName', 'membershipId', 'workspaceId']);
    expect(detail.body).not.toHaveProperty('responsibleMembership');
    const list = await account.client
      .get(path)
      .set('x-workspace-id', f.w.id)
      .expect(200);
    expect(list.body).toEqual([
      expect.objectContaining({ id: own, responsibleMember: expected }),
    ]);
    await account.client
      .get(`${path}/${other}`)
      .set('x-workspace-id', f.w.id)
      .expect(404);
    await account.client
      .get('/api/v1/provider/team')
      .set('x-workspace-id', f.w.id)
      .expect(403);
    await owner
      .get(`${path}/${own}`)
      .set('x-workspace-id', randomUUID())
      .expect(404);

    // Measure real SQL calls as the same authorized list grows, not mock calls.
    async function queryCount() {
      const spy = jest.spyOn(Client.prototype, 'query');
      try {
        await owner.get(path).set('x-workspace-id', f.w.id).expect(200);
        return spy.mock.calls.length;
      } finally {
        spy.mockRestore();
      }
    }
    const before = await queryCount();
    expect(before).toBeGreaterThan(0);
    for (let i = 0; i < 10; i++)
      await f.db.listing(f.w.id, f.w.owner, member.id);
    expect(await queryCount()).toBe(before);
    const overview = await account.client
      .get(`${path}/overview?limit=1`)
      .set('x-workspace-id', f.w.id)
      .expect(200);
    type OverviewPage = {
      items: { listing: { id: string; responsibleMember: unknown } }[];
      pagination: { hasMore: boolean; nextCursor: string };
    };
    const first = overview.body as OverviewPage;
    expect(first.items[0].listing.responsibleMember).toEqual(expected);
    expect(first.pagination.hasMore).toBe(true);
    const next = await account.client
      .get(
        `${path}/overview?limit=1&cursor=${encodeURIComponent(first.pagination.nextCursor)}`,
      )
      .set('x-workspace-id', f.w.id)
      .expect(200);
    expect((next.body as OverviewPage).items[0].listing.id).not.toBe(
      first.items[0].listing.id,
    );
    expect(
      (next.body as OverviewPage).items[0].listing.responsibleMember,
    ).toEqual(expected);
    const applicationOverview = await account.client
      .get(`${path}/${own}/application-overview`)
      .set('x-workspace-id', f.w.id)
      .expect(200);
    expect(applicationOverview.body).toMatchObject({
      listing: { id: own, responsibleMember: expected },
    });
    await f.db.prisma.user.update({
      where: { id: account.id },
      data: { name: 'Renamed current member' },
    });
    const renamed = await owner
      .get(`${path}/${own}`)
      .set('x-workspace-id', f.w.id)
      .expect(200);
    expect(renamed.body).toMatchObject({
      responsibleMember: { ...expected, displayName: 'Renamed current member' },
    });
    await f.db.applicationSql(f.w.id, async (c) => {
      await c.query('SELECT lock_workspace_ownership_revision($1,1)', [f.w.id]);
      await c.query(
        "UPDATE workspace_memberships SET status='SUSPENDED' WHERE id=$1",
        [member.id],
      );
    });
    await account.client
      .get(`${path}/${own}`)
      .set('x-workspace-id', f.w.id)
      .expect(404);
    const suspended = await owner
      .get(`${path}/${own}`)
      .set('x-workspace-id', f.w.id)
      .expect(200);
    expect(suspended.body).toMatchObject({
      responsibleMember: { ...expected, displayName: 'Renamed current member' },
    });
  });

  it('reads durable verification actors and keeps Applicant HTTP responses private', async () => {
    const owner = await f.owner();
    const applicant = f.client();
    const registered = await applicant
      .post('/api/v1/auth/register')
      .send({
        name: 'Applicant',
        email: `${randomUUID()}@identity.test`,
        password: 'StrongPass123',
        role: 'applicant',
        acceptedTerms: true,
        acceptedPrivacy: true,
      })
      .expect(201);
    const listing = await f.db.listing(f.w.id, f.w.owner);
    await f.db.applicationSql(f.w.id, async (c) => {
      await c.query('SELECT lock_workspace_ownership_revision($1,1)', [f.w.id]);
      await c.query(
        "UPDATE listings SET status='published',published_at=clock_timestamp() WHERE id=$1",
        [listing],
      );
    });
    const application = await f.db.prisma.application.create({
      data: {
        listingId: listing,
        applicantId: (registered.body as { id: string }).id,
        status: 'ACTIVE',
        activeAt: new Date(),
      },
    });
    const root = `/api/v1/provider/applications/${application.id}`;
    const requested = await owner
      .post(`${root}/verification-commands`)
      .set('x-workspace-id', f.w.id)
      .set('Idempotency-Key', randomUUID())
      .send({ operation: 'REQUEST', items: [{ type: 'SCHUFA' }] })
      .expect(200);
    const requestId = (requested.body as { requirements: { id: string }[] })
      .requirements[0].id;
    await owner
      .post(`${root}/verification-commands`)
      .set('x-workspace-id', f.w.id)
      .set('Idempotency-Key', randomUUID())
      .send({
        operation: 'DECIDE',
        requestId,
        expectedRevision: 1,
        evidenceFileId: null,
        expectedDecisionId: null,
        decision: 'WAIVED',
        reason: 'Not required for this application',
      })
      .expect(200);
    const stored = await f.db.prisma.verificationDecision.findFirstOrThrow({
      where: { applicationId: application.id },
    });
    const read = () =>
      owner
        .get(`${root}/verification-requirements`)
        .set('x-workspace-id', f.w.id)
        .expect(200);
    const initial = await read();
    const decisions = (initial.body as { items: { decision: unknown }[] })
      .items;
    expect(decisions).toHaveLength(1);
    expect(decisions[0].decision).toMatchObject({
      actor: { state: 'CAPTURED', snapshot: stored.actorSnapshot },
    });
    await f.db.prisma.user.update({
      where: { id: f.w.ownerUser },
      data: { name: 'Owner renamed after decision' },
    });
    expect((await read()).body).toEqual(initial.body);
    const publicResponse = await applicant
      .get(
        `/api/v1/applicant/applications/${application.id}/verification-requirements`,
      )
      .expect(200);
    const publicListing = await applicant
      .get(`/api/v1/listings/${listing}`)
      .expect(200);
    for (const response of [publicResponse, publicListing]) {
      const serialized = JSON.stringify(response.body);
      for (const key of [
        'responsibleMember',
        'actorMembershipId',
        'actorWorkspaceId',
        'actorDisplayNameAtTime',
        'actorColorAtTime',
        'actorSnapshot',
        'colorId',
      ])
        expect(serialized).not.toContain(key);
      expect(serialized).not.toContain(f.w.owner);
    }
    await owner
      .get(`${root}/verification-requirements`)
      .set('x-workspace-id', randomUUID())
      .expect(404);
  });
});
