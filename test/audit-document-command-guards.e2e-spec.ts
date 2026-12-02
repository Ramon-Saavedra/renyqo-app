import { randomUUID } from 'node:crypto';
import { AuditDocumentFixture } from './audit-document.fixture';
import { installTenantContext } from '../src/provider-tenancy/tenant-context';
import { assertApplicationRuntime } from '../src/provider-tenancy/application-runtime-verifier';
import { Pool } from 'pg';
import { execFileSync } from 'node:child_process';

jest.setTimeout(60000);
describe('Document command guards under actual restricted logins', () => {
  const f = new AuditDocumentFixture();
  beforeAll(() => f.start(1));
  afterAll(() => f.stop());
  beforeEach(() => f.mockStorage());
  afterEach(() => jest.restoreAllMocks());

  it('rejects NULL and unauthorized failure reasons before any Audit adapter can approve them', async () => {
    const e = await f.evidence();
    let adapterReached = false;
    for (const reason of [null, 'SCAN_FAILED', '', 'PROCESSING_TIMEOUT']) {
      await expect(
        f.db.applicationRuntime.$transaction(async (tx) => {
          await installTenantContext(tx, f.workspaces[0].id);
          await tx.applicationDocumentFile.update({
            where: { id: e.file.id },
            data: { state: 'FAILED', failureReason: reason },
          });
          adapterReached = true;
          await tx.$executeRaw`SELECT flush_document_human_effects(NULL,NULL,NULL,NULL,NULL,${e.applicationId}::uuid,${randomUUID()}::uuid)`;
        }),
      ).rejects.toThrow('Worker-only finalization');
    }
    expect(adapterReached).toBe(false);
    expect(
      await f.db.prisma.applicationDocumentFile.findUnique({
        where: { id: e.file.id },
      }),
    ).toMatchObject({ state: 'PROCESSING', failureReason: null });
    expect(
      (await f.events(e.listingId)).filter(
        (r) => r.action === 'document.processing.failed',
      ),
    ).toHaveLength(0);
  });

  it('permits the authorized storage-failure exception with required Applicant evidence', async () => {
    const e = await f.evidence();
    const grant = await f.db.prisma.sessionAuthGrant.findFirstOrThrow({
      where: { userId: e.applicant.id },
    });
    await f.db.applicationRuntime.$transaction(async (tx) => {
      await installTenantContext(tx, f.workspaces[0].id);
      await tx.applicationDocumentFile.update({
        where: { id: e.file.id },
        data: { state: 'FAILED', failureReason: 'STORAGE_FAILED' },
      });
      await tx.$executeRaw`SELECT flush_document_human_effects(${e.applicant.id}::uuid,1,${grant.sid},NULL,NULL,${e.applicationId}::uuid,${randomUUID()}::uuid)`;
    });
    expect(
      (await f.events(e.listingId)).filter(
        (r) => r.action === 'document.upload.failed',
      ),
    ).toHaveLength(1);
  });

  it('rejects invalid API attachment and acknowledgement variants', async () => {
    const e = await f.evidence();
    await f.db.prisma.applicationDocumentFile.update({
      where: { id: e.file.id },
      data: { versionId: null, etag: null },
    });
    for (const versionId of ['', ' ', 'null']) {
      await expect(
        f.db.applicationRuntime.$transaction(async (tx) => {
          await installTenantContext(tx, f.workspaces[0].id);
          await tx.applicationDocumentFile.update({
            where: { id: e.file.id },
            data: { versionId, etag: 'etag' },
          });
        }),
      ).rejects.toThrow('Immutable document version');
    }
    await expect(
      f.db.applicationRuntime.$transaction(async (tx) => {
        await installTenantContext(tx, f.workspaces[0].id);
        await tx.applicationDocumentFile.update({
          where: { id: e.file.id },
          data: { reviewedAt: new Date() },
        });
      }),
    ).rejects.toThrow('Immutable document acknowledgement');
  });

  it('rejects incomplete worker bindings without activity or success evidence, then accepts a complete persisted binding', async () => {
    const e = await f.evidence();
    await f.db.prisma.applicationDocumentFile.update({
      where: { id: e.file.id },
      data: { versionId: null, etag: null },
    });
    const inputs: [string | null, string | null][] = [
      [null, null],
      ['version', null],
      [null, 'etag'],
      ['null', 'etag'],
      ['', 'etag'],
      [' ', 'etag'],
      ['version', ''],
      ['version', ' '],
    ];
    for (const [version, etag] of inputs) {
      await expect(
        f.worker.database.finalize(
          e.file.id,
          version,
          etag,
          'COMPLETED/NO_THREATS_FOUND',
          'CLEAN',
        ),
      ).rejects.toMatchObject({ code: '22023' });
    }
    expect(
      await f.db.prisma.applicationDocumentFile.findUnique({
        where: { id: e.file.id },
      }),
    ).toMatchObject({
      state: 'PROCESSING',
      versionId: null,
      etag: null,
      availableAt: null,
    });
    expect(
      await f.db.prisma.applicationActivity.count({
        where: { applicationId: e.applicationId, type: 'DOCUMENT_UPLOADED' },
      }),
    ).toBe(0);
    expect(
      (await f.events(e.listingId)).filter((r) =>
        r.action.startsWith('document.'),
      ),
    ).toHaveLength(0);
    await f.worker.database.finalize(
      e.file.id,
      'complete-version',
      'complete-etag',
      'COMPLETED/NO_THREATS_FOUND',
      'CLEAN',
    );
    expect(
      await f.db.prisma.applicationDocumentFile.findUnique({
        where: { id: e.file.id },
      }),
    ).toMatchObject({
      state: 'AVAILABLE',
      versionId: 'complete-version',
      etag: 'complete-etag',
    });
    expect(
      (await f.events(e.listingId)).filter(
        (r) => r.action === 'document.processing.available',
      ),
    ).toHaveLength(1);
  });

  it('identifies the physical API login even with a non-inheriting SET ROLE edge', async () => {
    const e = await f.evidence();
    const pool = new Pool({ connectionString: f.db.applicationUrl, max: 1 });
    const login = `"${f.db.applicationLogin}"`;
    await f.db.pool
      .query(`GRANT renyqo_application_runtime TO ${login} WITH INHERIT FALSE;
      GRANT USAGE ON SCHEMA "${f.db.schema}" TO ${login};
      GRANT SELECT,UPDATE ON application_document_files TO ${login};
      GRANT SELECT ON application_document_requests TO ${login};
      CREATE POLICY probe_direct_api ON application_document_files TO ${login} USING(id='${e.file.id}') WITH CHECK(id='${e.file.id}')`);
    try {
      await expect(
        assertApplicationRuntime(f.db.applicationRuntime),
      ).rejects.toThrow();
      expect(() =>
        execFileSync(
          process.execPath,
          ['scripts/provision-application-runtime.cjs'],
          {
            env: {
              ...process.env,
              MIGRATION_DATABASE_URL: process.env['E2E_DATABASE_URL'],
              APPLICATION_DATABASE_URL: f.db.applicationUrl,
            },
            stdio: 'pipe',
          },
        ),
      ).toThrow();
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SET LOCAL ROLE renyqo_application_runtime`);
        await client.query(
          "SELECT set_config('app.workspace_id',$1,true),set_config('app.tenant_xid',pg_current_xact_id()::text,true)",
          [f.workspaces[0].id],
        );
        await client.query('RESET ROLE');
        await expect(
          client.query(
            "UPDATE application_document_files SET state='failed',failure_reason=NULL WHERE id=$1",
            [e.file.id],
          ),
        ).rejects.toThrow('Worker-only finalization');
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
      // The physical session remains evidence-bound even inside an inherited
      // grant role: omitting the adapter must fail at COMMIT.
      const evidenceClient = await pool.connect();
      try {
        await evidenceClient.query('BEGIN');
        await evidenceClient.query('SET LOCAL ROLE renyqo_application_runtime');
        await evidenceClient.query(
          "SELECT set_config('app.workspace_id',$1,true),set_config('app.tenant_xid',pg_current_xact_id()::text,true)",
          [f.workspaces[0].id],
        );
        await evidenceClient.query(
          "UPDATE application_document_files SET state='failed',failure_reason='STORAGE_FAILED' WHERE id=$1",
          [e.file.id],
        );
        await expect(evidenceClient.query('COMMIT')).rejects.toThrow(
          'Required audit',
        );
      } finally {
        await evidenceClient.query('ROLLBACK');
        evidenceClient.release();
      }
    } finally {
      await f.db.pool
        .query(`GRANT renyqo_application_runtime TO ${login} WITH INHERIT TRUE;
        DROP POLICY probe_direct_api ON application_document_files;
        REVOKE SELECT ON application_document_requests FROM ${login};
        REVOKE SELECT,UPDATE ON application_document_files FROM ${login};REVOKE USAGE ON SCHEMA "${f.db.schema}" FROM ${login}`);
      await pool.end();
    }
    await expect(
      assertApplicationRuntime(f.db.applicationRuntime),
    ).resolves.toBeUndefined();
  });
  it('does not allow the API to erase or rewrite an existing acknowledgement', async () => {
    const e = await f.evidence();
    await f.finalize(e.file);
    const owner = await f.login(f.workspaces[0].ownerUser);
    await owner
      .post(
        `/api/v1/provider/applications/${e.applicationId}/documents/${e.file.id}/review`,
      )
      .set('x-workspace-id', f.workspaces[0].id)
      .send({ status: 'REVIEWED' })
      .expect(201);
    for (const reviewedAt of [null, new Date(0)])
      await expect(
        f.db.applicationRuntime.$transaction(async (tx) => {
          await installTenantContext(tx, f.workspaces[0].id);
          await tx.applicationDocumentFile.update({
            where: { id: e.file.id },
            data: { reviewedAt },
          });
        }),
      ).rejects.toThrow('Immutable document acknowledgement');
    expect(
      (await f.events(e.listingId)).filter(
        (row) => row.action === 'document.reviewed',
      ),
    ).toHaveLength(1);
  });
  it('rejects a direct worker call for a different bound version without success facts', async () => {
    const e = await f.evidence();
    await expect(
      f.worker.database.finalize(
        e.file.id,
        'other-version',
        e.file.etag,
        'COMPLETED/NO_THREATS_FOUND',
        'CLEAN',
      ),
    ).rejects.toMatchObject({ code: '22023' });
    expect(
      await f.db.prisma.applicationDocumentFile.findUnique({
        where: { id: e.file.id },
      }),
    ).toMatchObject({ state: 'PROCESSING', versionId: e.file.versionId });
    expect(
      await f.db.prisma.applicationActivity.count({
        where: { applicationId: e.applicationId, type: 'DOCUMENT_UPLOADED' },
      }),
    ).toBe(0);
  });
});
