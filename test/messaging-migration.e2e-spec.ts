import { ListingWorkspaceFixture } from './listing-workspace.fixture';
import { memberActorSnapshot } from '../src/member-presentation/actor-snapshot.contract';
import { ApplicationMessageService } from '../src/application-conversation/application-message.service';
import { ConversationSide } from '../src/generated/prisma/enums';
import { execFileSync } from 'node:child_process';
import {
  seedEntitlementTestCatalog,
  assignEntitlementTestPlan,
} from './entitlement-test-catalog';
import { installTenantContext } from '../src/provider-tenancy/tenant-context';

jest.setTimeout(60000);
describe('Populated messaging upgrade and existing-login reprovision', () => {
  const f = new ListingWorkspaceFixture();
  let message: string,
    historicalApplicantId: string,
    conversation: string,
    member: string,
    workspace: string;
  const readAt = new Date('2026-10-10T12:00:00Z');
  // The legacy timestamp has no timezone; pg's Date encoding uses the host TZ.
  const legacyReadAt = readAt.toISOString();
  beforeAll(async () => {
    await f.start();
    const w = await f.organization();
    member = w.owner;
    workspace = w.id;
    await f.activateApplication(async () => {
      await seedEntitlementTestCatalog(f.pool);
      await f.tx(async (tx) => {
        await installTenantContext(tx, w.id);
        await tx.$executeRaw`SELECT lock_workspace_ownership_revision(${w.id}::uuid,1)`;
        await assignEntitlementTestPlan(tx, w.id, w.owner);
      });
      const listingId = await f.listing(w.id, w.owner);
      const application = await f.prisma.application.create({
        data: {
          listingId,
          applicantId: await f.user(),
          status: 'ACTIVE',
          activeAt: new Date(),
        },
      });
      const row = await f.prisma.applicationConversation.create({
        data: { applicationId: application.id },
      });
      conversation = row.id;
      // Use the pre-upgrade SQL shape; the generated client already knows the
      // new columns and cannot select them before this migration is applied.
      const legacy = await f.pool.query<{ id: string }>(
        `INSERT INTO application_messages(id,conversation_id,sequence,sender_type,body,read_at)
         VALUES(gen_random_uuid(),$1,1,'provider','Original legacy body',$2) RETURNING id`,
        [conversation, legacyReadAt],
      );
      message = legacy.rows[0].id;
      const historicalApplicant = await f.pool.query<{ id: string }>(
        `INSERT INTO application_messages(id,conversation_id,sequence,sender_type,body,read_at)
         VALUES(gen_random_uuid(),$1,4,'applicant','Historical applicant body',$2) RETURNING id`,
        [conversation, legacyReadAt],
      );
      historicalApplicantId = historicalApplicant.rows[0].id;
    });
  });
  afterAll(() => f.stop());
  it('preserves legacy body/sequence/readAt without attributing a present-day member', async () => {
    const row = await f.prisma.applicationMessage.findUniqueOrThrow({
      where: { id: message },
    });
    expect(row).toMatchObject({
      body: 'Original legacy body',
      sequence: 1,
      readAt,
      senderMembershipId: null,
      senderSnapshot: null,
      firstReaderMembershipId: null,
      firstReaderSnapshot: null,
    });
    const historical = await f.prisma.applicationMessage.findUniqueOrThrow({
      where: { id: historicalApplicantId },
    });
    expect(historical).toMatchObject({
      body: 'Historical applicant body',
      readAt,
      firstReaderMembershipId: null,
      firstReaderSnapshot: null,
    });
    expect(
      new ApplicationMessageService().toDto(
        historical,
        ConversationSide.PROVIDER,
      ).firstReader,
    ).toEqual({ state: 'LEGACY_UNSNAPSHOTTED', snapshot: null });
    expect(
      new ApplicationMessageService().toDto(historical),
    ).not.toHaveProperty('firstReader');
    expect(
      new ApplicationMessageService().toDto(row, ConversationSide.PROVIDER)
        .sender,
    ).toEqual({ state: 'LEGACY_UNSNAPSHOTTED', snapshot: null });
    expect(memberActorSnapshot(row.senderSnapshot)).toBeNull();
  });
  it('does not allow new legacy provider messages or backfill legacy actor attribution', async () => {
    await expect(
      f.applicationSql(workspace, (c) =>
        c.query(
          "INSERT INTO application_messages(id,conversation_id,sequence,sender_type,body) VALUES(gen_random_uuid(),$1,2,'provider','New legacy bypass')",
          [conversation],
        ),
      ),
    ).rejects.toThrow();
    await expect(
      f.applicationSql(workspace, (c) =>
        c.query(
          'UPDATE application_messages SET sender_membership_id=$1 WHERE id=$2',
          [member, message],
        ),
      ),
    ).rejects.toThrow();
  });
  it('supports repeated provisioning of the same physical restricted login', () => {
    const admin = new URL(process.env['E2E_DATABASE_URL']!);
    admin.searchParams.set('schema', f.schema);
    for (let n = 0; n < 2; n++)
      execFileSync(
        process.execPath,
        ['scripts/provision-application-runtime.cjs'],
        {
          env: {
            ...process.env,
            MIGRATION_DATABASE_URL: admin.toString(),
            APPLICATION_DATABASE_URL: f.applicationUrl,
          },
          stdio: 'pipe',
        },
      );
  });
  it('keeps canonical conversation binding immutable', async () => {
    await expect(
      f.applicationSql(workspace, (c) =>
        c.query(
          'UPDATE application_conversations SET application_id=gen_random_uuid() WHERE id=$1',
          [conversation],
        ),
      ),
    ).rejects.toThrow();
  });
});
