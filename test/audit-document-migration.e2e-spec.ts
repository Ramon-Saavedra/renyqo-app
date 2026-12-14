import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { Pool } from 'pg';
import { WorkspaceFixture } from './provider-workspaces.fixture';
import { auditVerificationMigrations } from './audit-migrations.fixture';
import { messagingMigrations } from './messaging-migrations.fixture';
import { providerDeliveryMigrations } from './provider-delivery-migrations.fixture';
import { createPublishedListingForProvider } from './e2e-workspace-listing';
import { createDocumentEvidenceFixture } from './document-requirement-fixture';
import { auditEvent } from './audit.fixture';
import { AuditWriter } from '../src/audit/persistence/audit-writer';
import { installTenantContext } from '../src/provider-tenancy/tenant-context';

jest.setTimeout(120000);
describe('Slice 5 fresh deployment and populated upgrade', () => {
  const upgrade = new WorkspaceFixture();
  const schema = `slice5_deploy_${randomUUID().replaceAll('-', '')}`;
  let admin: Pool;
  beforeAll(async () => {
    await upgrade.start(auditVerificationMigrations[0]);
    admin = new Pool({
      connectionString: process.env['E2E_DATABASE_URL'],
      max: 1,
    });
    await admin.query(`CREATE SCHEMA "${schema}"`);
  });
  afterAll(async () => {
    try {
      await upgrade.stop();
    } finally {
      if (admin) {
        await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
        await admin.end();
      }
    }
  });
  const cli = (args: string[], url: string) =>
    execFileSync(
      process.execPath,
      ['node_modules/prisma/build/index.js', ...args],
      {
        env: {
          ...process.env,
          MIGRATION_DATABASE_URL: url,
          // Migration commands must prefer the deployment URL over runtime authority.
          DATABASE_URL:
            'postgresql://restricted:invalid@127.0.0.1:1/unreachable',
        },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
  it('preserves populated document evidence and existing ledger without backfilled claims', async () => {
    const provider = await upgrade.user();
    const listing = await createPublishedListingForProvider(
      upgrade.prisma,
      provider,
      { displayOrder: 1, title: 'Upgrade retained document' },
    );
    const application = await upgrade.prisma.application.create({
      data: {
        listingId: listing.id,
        applicantId: await upgrade.user(),
        status: 'ACTIVE',
        activeAt: new Date(),
      },
    });
    const evidence = await createDocumentEvidenceFixture(upgrade.prisma, {
      data: {
        applicationId: application.id,
        type: 'INCOME_PROOF',
        definitionKey: 'INCOME_PROOF',
        round: 1,
      },
      state: 'AVAILABLE',
      bucket: 'upgrade-private',
      now: new Date(),
    });
    const before = await upgrade.prisma.applicationDocumentFile.findUnique({
      where: { id: evidence.file!.id },
    });
    await upgrade.tx(async (tx) => {
      await installTenantContext(tx, listing.workspaceId);
      await new AuditWriter().append(tx, auditEvent(listing.workspaceId));
    });
    const ledger = await upgrade.prisma.auditEvent.findMany();
    expect(ledger).toHaveLength(1);
    for (const name of [
      ...auditVerificationMigrations,
      ...messagingMigrations,
      ...providerDeliveryMigrations,
    ])
      await upgrade.pool.query(
        readFileSync(`prisma/migrations/${name}/migration.sql`, 'utf8'),
      );
    expect(
      await upgrade.prisma.applicationDocumentFile.findUnique({
        where: { id: evidence.file!.id },
      }),
    ).toEqual(before);
    expect(await upgrade.prisma.auditEvent.findMany()).toEqual(ledger);
    expect(await upgrade.prisma.auditDocumentEffect.count()).toBe(0);
    const url = new URL(process.env['E2E_DATABASE_URL']!);
    url.searchParams.set('schema', upgrade.schema);
    expect(
      cli(
        [
          'migrate',
          'diff',
          '--from-config-datasource',
          '--to-schema',
          'prisma/schema.prisma',
          '--exit-code',
        ],
        url.href,
      ),
    ).toContain('No difference detected');
  });
  it('deploys every migration from zero, repeats deployment, and has zero Prisma drift', () => {
    const url = new URL(process.env['E2E_DATABASE_URL']!);
    url.searchParams.set('schema', schema);
    const first = cli(['migrate', 'deploy'], url.href),
      second = cli(['migrate', 'deploy'], url.href);
    expect(first).toContain('All migrations have been successfully applied');
    expect(second).toContain('No pending migrations');
    const drift = cli(
      [
        'migrate',
        'diff',
        '--from-config-datasource',
        '--to-schema',
        'prisma/schema.prisma',
        '--script',
      ],
      url.href,
    );
    expect(
      drift
        .split(';')
        .map((s) => s.replace(/--[^\n]*/g, '').trim())
        .filter(Boolean),
    ).toEqual([]);
  });
});
