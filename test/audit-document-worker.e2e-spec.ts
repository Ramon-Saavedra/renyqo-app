import { AuditLifecycleFixture } from './audit-lifecycle.fixture';
import { createDocumentEvidenceFixture } from './document-requirement-fixture';
import { ApplicationDocumentFinalizationService } from '../src/application-documents/application-document-finalization.service';
import { ApplicationDocumentStorageService } from '../src/application-documents/application-document-storage.service';
import { DocumentWorkerFixture } from './document-worker.fixture';
import { assertDocumentWorkerRole } from '../src/application-documents/worker/document-worker-role';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';

jest.setTimeout(60000);
describe('Document finalization through the dedicated restricted worker login', () => {
  const f = new AuditLifecycleFixture();
  const worker = new DocumentWorkerFixture(f.db);
  beforeAll(async () => {
    await f.start(2);
    await worker.start();
  });
  afterAll(async () => {
    try {
      await worker.stop();
    } finally {
      await f.stop();
    }
  });
  afterEach(() => jest.restoreAllMocks());

  it('provisions an isolated worker login and rejects the application login', async () => {
    expect(() => f.app.get(ApplicationDocumentFinalizationService)).toThrow();
    const login = `document_worker_${randomUUID().replaceAll('-', '')}`;
    const url = new URL(f.db.applicationUrl);
    url.username = login;
    url.password = randomUUID();
    const worker = new Pool({ connectionString: url.toString(), max: 1 });
    try {
      execFileSync(
        process.execPath,
        ['scripts/provision-document-worker.cjs'],
        {
          env: {
            ...process.env,
            MIGRATION_DATABASE_URL: process.env['E2E_DATABASE_URL'],
            DOCUMENT_WORKER_DATABASE_URL: url.toString(),
          },
          stdio: 'pipe',
        },
      );
      await expect(assertDocumentWorkerRole(worker)).resolves.toBeUndefined();
      await expect(
        assertDocumentWorkerRole(f.db.applicationPool),
      ).rejects.toThrow('Unsafe document worker database credential');
      await expect(worker.query('SELECT id FROM users')).rejects.toMatchObject({
        code: '42501',
      });
      await expect(
        worker.query('SET ROLE renyqo_application_runtime'),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(
        f.db.applicationPool.query('SET ROLE renyqo_document_worker'),
      ).rejects.toMatchObject({ code: '42501' });
    } finally {
      await worker.end();
      const database = decodeURIComponent(url.pathname.slice(1));
      await f.db.admin.query(
        `REVOKE CONNECT ON DATABASE "${database.replaceAll('"', '""')}" FROM "${login}"`,
      );
      await f.db.admin.query(`DROP ROLE IF EXISTS "${login}"`);
    }
  });

  it('finalizes the exact version and does not repeat the committed activity on replay', async () => {
    const listingId = await f.published();
    const applicant = await f.applicant();
    const response = await applicant.client
      .post(`/api/v1/listings/${listingId}/apply`)
      .expect(201);
    const applicationId = (response.body as { id: string }).id;
    const { file } = await createDocumentEvidenceFixture(f.db.prisma, {
      data: {
        applicationId,
        type: 'INCOME_PROOF',
        round: 1,
        definitionKey: 'INCOME_PROOF',
      },
      bucket: 'slice5-test',
      state: 'PROCESSING',
      now: new Date(),
    });
    const row = await f.db.prisma.applicationDocumentFile.update({
      where: { id: file!.id },
      data: { versionId: 'bound-test-version', etag: 'bound-test-etag' },
    });
    const [snapshot] = await worker.database.files(row.storageKey);
    expect(snapshot.createdAt).toEqual(row.createdAt);
    expect(snapshot.expiresAt).toEqual(row.expiresAt);
    expect(snapshot.recoverAfter).toEqual(row.recoverAfter);
    const [role] = (
      await f.db.applicationPool.query<{
        login: string;
        rolsuper: boolean;
        rolbypassrls: boolean;
      }>(
        'SELECT current_user AS login, rolsuper, rolbypassrls FROM pg_roles WHERE rolname=current_user',
      )
    ).rows;
    expect(role).toEqual({
      login: f.db.applicationLogin,
      rolsuper: false,
      rolbypassrls: false,
    });
    await expect(
      f.db.applicationPool.query(
        'SELECT * FROM resolve_document_worker_route($1)',
        [row.id],
      ),
    ).rejects.toMatchObject({ code: '42501' });
    jest
      .spyOn(f.app.get(ApplicationDocumentStorageService), 'evidence')
      .mockResolvedValue('CLEAN');
    const finalizer = new ApplicationDocumentFinalizationService(
      worker.database,
      f.app.get(ApplicationDocumentStorageService),
    );
    const verdict = {
      bucket: row.bucket,
      key: row.storageKey,
      versionId: row.versionId!,
      etag: row.etag!,
      occurredAt: new Date(),
      verdict: 'COMPLETED/NO_THREATS_FOUND',
      clean: true,
    };
    await finalizer.process({ ...verdict, versionId: 'other-version' });
    expect(
      await f.db.prisma.applicationDocumentFile.findUnique({
        where: { id: row.id },
      }),
    ).toMatchObject({ state: 'PROCESSING' });
    await finalizer.process(verdict);
    await finalizer.process(verdict);
    expect(
      await f.db.prisma.applicationDocumentFile.findUnique({
        where: { id: row.id },
      }),
    ).toMatchObject({ state: 'AVAILABLE' });
    expect(
      await f.db.prisma.applicationActivity.count({
        where: { applicationId, type: 'DOCUMENT_UPLOADED' },
      }),
    ).toBe(1);
  });
});
