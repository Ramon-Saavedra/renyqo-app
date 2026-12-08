require('reflect-metadata');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const bcrypt = require('bcrypt');
const { Pool } = require('pg');
const { PrismaPg } = require('@prisma/adapter-pg');
const { PrismaClient } = require('../../../dist/generated/prisma/client');
const load = (name) => require(`../../../dist/provider-workspaces/${name}`);
let stage = 'database';

async function seed() {
  const pool = new Pool({
    connectionString: process.env.MIGRATION_DATABASE_URL,
  });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  try {
    assert.equal(
      (await pool.query('SELECT current_database() AS name')).rows[0].name,
      'renyqo_e2e',
    );
    const passwordHash = await bcrypt.hash('RuntimeValidationOnly123!', 12);
    const users = {};
    for (const [key, role] of [
      ['provider', 'PROVIDER'],
      ['applicant', 'APPLICANT'],
      ['outsider', 'APPLICANT'],
    ]) {
      stage = `user-${key}`;
      users[key] = await prisma.user.create({
        data: {
          id: randomUUID(),
          role,
          name: 'Synthetic runtime validation',
          email: `${randomUUID()}@runtime.invalid`,
          passwordHash,
          acceptedTermsAt: new Date(),
          acceptedPrivacyAt: new Date(),
        },
      });
    }
    const { WorkspaceEstablishment } = load('workspace-establishment');
    const { WorkspaceRepository } = load('persistence/workspace.repository');
    const { MembershipIdentityRepository } = load(
      'persistence/membership-identity.repository',
    );
    const { PersonalAllocationRepository } = load(
      'persistence/personal-allocation.repository',
    );
    const { OrganizationProfileRepository } = load(
      'persistence/organization-profile.repository',
    );
    const establishment = new WorkspaceEstablishment(
      new WorkspaceRepository(),
      new MembershipIdentityRepository(),
      new PersonalAllocationRepository(),
      new OrganizationProfileRepository(),
    );
    const workspaceId = randomUUID(),
      membershipId = randomUUID(),
      listingId = randomUUID(),
      planId = randomUUID();
    stage = 'workspace-establishment';
    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.workspace_id',${workspaceId},true),set_config('app.tenant_xid',pg_current_xact_id()::text,true)`;
        await establishment.withinTransaction(tx, {
          workspaceId,
          membershipId,
          userId: users.provider.id,
          kind: 'ORGANIZATION',
          displayName: 'Synthetic runtime workspace',
          legalName: 'Runtime validation GmbH',
        });
        await tx.$executeRaw`SELECT set_config('app.workspace_id',${workspaceId},true),set_config('app.tenant_xid',pg_current_xact_id()::text,true)`;
        await tx.$executeRaw`SELECT lock_workspace_ownership_revision(${workspaceId}::uuid,1)`;
        stage = 'synthetic-plan';
        await tx.$executeRaw`INSERT INTO plan_versions(id,plan_key,version,workspace_kind,max_listings,max_seats)
        VALUES(${planId}::uuid,'LOCAL_RUNTIME_VALIDATION',1,'ORGANIZATION',10,10)`;
        await tx.$executeRaw`UPDATE workspace_plan_assignments SET plan_version_id=${planId}::uuid,
        source='INTERNAL',change_mode='VOLUNTARY',command_id=gen_random_uuid(),actor_membership_id=${membershipId}::uuid
        WHERE workspace_id=${workspaceId}::uuid`;
        stage = 'synthetic-listing';
        await tx.$executeRaw`INSERT INTO listings(id,workspace_id,created_by_membership_id,responsible_membership_id,display_order,title,photos)
        VALUES(${listingId}::uuid,${workspaceId}::uuid,${membershipId}::uuid,${membershipId}::uuid,1,'Synthetic runtime listing',ARRAY[]::text[])`;
        await tx.$executeRaw`INSERT INTO listing_assignment_transitions(id,workspace_id,listing_id,sequence,new_membership_id,reason,initiated_by_membership_id,command_id)
        VALUES(${randomUUID()}::uuid,${workspaceId}::uuid,${listingId}::uuid,1,${membershipId}::uuid,'INITIAL',${membershipId}::uuid,${randomUUID()}::uuid)`;
        await tx.$executeRaw`UPDATE listings SET status='published',published_at=clock_timestamp(),minimum_household_net_income=2000 WHERE id=${listingId}::uuid`;
      },
      { isolationLevel: 'Serializable' },
    );
    stage = 'synthetic-application';
    const application = await prisma.application.create({
      data: {
        listingId,
        applicantId: users.applicant.id,
        status: 'ACTIVE',
        activeAt: new Date(),
      },
    });
    console.log(
      JSON.stringify({
        workspaceId,
        listingId,
        applicationId: application.id,
        users: Object.fromEntries(
          Object.entries(users).map(([key, user]) => [
            key,
            { id: user.id, email: user.email },
          ]),
        ),
      }),
    );
  } finally {
    await prisma.$disconnect();
    await pool.end();
  }
}
void seed().catch((error) => {
  require('node:fs').writeFileSync(
    '/tmp/seed-error.json',
    JSON.stringify({ stage, code: error.code, meta: error.meta }, null, 2),
  );
  console.error(
    JSON.stringify({
      signal: 'SYNTHETIC_SEED_FAILED',
      stage,
      code: error.code || error.name,
    }),
  );
  process.exitCode = 1;
});
