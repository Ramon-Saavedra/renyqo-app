// Isolated prerequisites only: business journeys are deliberately not seeded.
const { randomUUID, randomBytes } = require('node:crypto');
const fs = require('node:fs');
async function provision(prisma, pool, deps) {
  const load = (name) => deps(`./dist/provider-workspaces/${name}`);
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
  const bcrypt = deps('bcrypt');
  const manifest = { run: process.env.CROSS_RUN, scenarios: {} };
  if (!/^renyqo-cross-[a-z0-9-]+$/.test(manifest.run))
    throw new Error('FIXTURE_RUN_REFUSED');
  for (const scenario of require('./suites.cjs').suite(process.env.CROSS_SUITE)
    .scenarios) {
    const actors = {};
    const password = randomBytes(24).toString('hex');
    const passwordHash = await bcrypt.hash(password, 12);
    for (const key of [
      'provider',
      'foreign',
      ...Array.from({ length: 8 }, (_, i) => `a${i + 1}`),
    ]) {
      const provider = ['provider', 'foreign'].includes(key);
      const actor = await prisma.user.create({
        data: {
          role: provider ? 'PROVIDER' : 'APPLICANT',
          name: `Cross ${scenario} ${key}`,
          email: `${randomUUID()}@cross-stack.invalid`,
          passwordHash,
          acceptedTermsAt: new Date(),
          acceptedPrivacyAt: new Date(),
        },
      });
      actors[key] = {
        id: actor.id,
        email: actor.email,
        name: actor.name,
        password,
      };
      if (!provider) {
        await prisma.applicantProfile.create({
          data: {
            applicantId: actor.id,
            introduction: 'Synthetic rental acceptance applicant',
            householdNetIncome: 5000,
            peopleCount: 1,
            adultsCount: 1,
            childrenCount: 0,
            hasPets: false,
            isSmoker: false,
            schufaAvailable: true,
            incomeProofAvailable: true,
          },
        });
        continue;
      }
      const workspaceId = randomUUID(),
        membershipId = randomUUID(),
        planId = randomUUID();
      await prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.workspace_id',${workspaceId},true),set_config('app.tenant_xid',pg_current_xact_id()::text,true)`;
          await establishment.withinTransaction(tx, {
            workspaceId,
            membershipId,
            userId: actor.id,
            kind: 'ORGANIZATION',
            displayName: `Cross ${scenario} ${key}`,
            legalName: 'Synthetic acceptance organization',
          });
          await tx.$executeRaw`SELECT lock_workspace_ownership_revision(${workspaceId}::uuid,1)`;
          await tx.$executeRaw`INSERT INTO plan_versions(id,plan_key,version,workspace_kind,max_listings,max_seats) VALUES(${planId}::uuid,${'CROSS_STACK_' + planId},1,'ORGANIZATION',3,2)`;
          await tx.$executeRaw`UPDATE workspace_plan_assignments SET plan_version_id=${planId}::uuid,source='INTERNAL',command_id=gen_random_uuid(),actor_membership_id=${membershipId}::uuid WHERE workspace_id=${workspaceId}::uuid`;
        },
        { isolationLevel: 'Serializable' },
      );
      Object.assign(actors[key], { workspaceId, membershipId });
    }
    manifest.scenarios[scenario] = actors;
  }
  const suiteName = process.env.CROSS_SUITE;
  const needsPhase3a =
    suiteName.startsWith('phase3a') || suiteName === 'phase3b';
  const needsPhase3b = suiteName.startsWith('phase3b');
  if (needsPhase3a)
    await require('./fixtures/phase3a.cjs').provision(prisma, deps, manifest);
  if (needsPhase3b)
    await require('./fixtures/phase3b.cjs').provision(prisma, deps, manifest);
  // This identity exists only in this disposable database. BYPASSRLS permits
  // observations across the synthetic workspaces; table ACLs grant SELECT only.
  const observer = new URL(process.env.OBSERVER_DATABASE_URL);
  if (
    observer.hostname !== 'db' ||
    observer.pathname !== '/renyqo_e2e' ||
    observer.username !== 'cross_stack_observer' ||
    !/^[a-f0-9]{64}$/.test(observer.password)
  )
    throw new Error('OBSERVER_IDENTITY_REFUSED');
  const existing = await pool.query(
    "SELECT 1 FROM pg_roles WHERE rolname='cross_stack_observer'",
  );
  if (existing.rowCount) {
    const binding = await pool.query(
      'SELECT run FROM cross_stack.run_identity',
    );
    if (binding.rowCount !== 1 || binding.rows[0].run !== manifest.run)
      throw new Error('OBSERVER_REUSE_REFUSED');
  } else {
    await pool.query(
      `CREATE ROLE cross_stack_observer LOGIN PASSWORD '${observer.password}' NOSUPERUSER NOINHERIT NOCREATEDB NOCREATEROLE NOREPLICATION BYPASSRLS`,
    );
    await pool.query(
      'ALTER ROLE cross_stack_observer SET default_transaction_read_only = on',
    );
    await pool.query(
      'GRANT CONNECT ON DATABASE renyqo_e2e TO cross_stack_observer',
    );
    await pool.query('GRANT USAGE ON SCHEMA public TO cross_stack_observer');
    await pool.query(
      'GRANT SELECT ON listings, applications, application_activities, notifications, viewing_workflows, viewing_proposals, viewing_appointments, application_viewings, application_consideration_positions, outbox_events, workspace_memberships TO cross_stack_observer',
    );
    await pool.query('CREATE SCHEMA cross_stack');
    await pool.query(
      'CREATE TABLE cross_stack.run_identity (run text PRIMARY KEY)',
    );
    await pool.query('INSERT INTO cross_stack.run_identity VALUES ($1)', [
      manifest.run,
    ]);
    await pool.query(
      'GRANT USAGE ON SCHEMA cross_stack TO cross_stack_observer',
    );
    await pool.query(
      'GRANT SELECT ON cross_stack.run_identity TO cross_stack_observer',
    );
  }
  if (needsPhase3a)
    await pool.query(
      'GRANT SELECT ON listing_events, application_viewing_outcomes, application_viewing_interests, application_no_show_consequences, viewing_command_receipts, application_eligibility_assessments, application_eligibility_checks TO cross_stack_observer',
    );
  if (needsPhase3b)
    await pool.query(
      'GRANT SELECT ON application_conversations, application_messages, conversation_member_read_states TO cross_stack_observer',
    );
  fs.writeFileSync('/fixture/actors.json', JSON.stringify(manifest), {
    mode: 0o600,
    flag: 'wx',
  });
}
module.exports = { provision };
