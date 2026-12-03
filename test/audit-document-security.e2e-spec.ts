import { assertDocumentApiRole } from '../src/application-documents/document-api-role';
import { Readable } from 'node:stream';
import { StreamableFile } from '@nestjs/common';
import { Pool } from 'pg';
import { AuditDocumentFixture } from './audit-document.fixture';
import { installTenantContext } from '../src/provider-tenancy/tenant-context';
import { assertDocumentWorkerRole } from '../src/application-documents/worker/document-worker-role';
import { DocumentWorkerDatabase } from '../src/application-documents/worker/document-worker.database';

jest.setTimeout(60000);
describe('Slice 5 exact-version download dispatch and authority fences', () => {
  const f = new AuditDocumentFixture();
  beforeAll(() => f.start());
  afterAll(() => f.stop());
  beforeEach(() => f.mockStorage());
  afterEach(() => jest.restoreAllMocks());
  it('preserves OWNER, assigned AGENT and Applicant downloads, with one evidence fact per dispatch', async () => {
    const e = await f.evidence();
    await f.finalize(e.file);
    for (const user of [
      f.workspaces[0].ownerUser,
      f.workspaces[0].agents[0].userId,
    ]) {
      const client = await f.login(user);
      await client
        .get(
          `/api/v1/provider/applications/${e.applicationId}/documents/${e.file.id}/content`,
        )
        .set('x-workspace-id', f.workspaces[0].id)
        .expect(200);
    }
    await e.applicant.client
      .get(
        `/api/v1/applicant/applications/${e.applicationId}/documents/${e.file.id}/content`,
      )
      .expect(200);
    const events = (await f.events(e.listingId)).filter(
      (r) => r.action === 'document.download.authorized',
    );
    expect(events).toHaveLength(3);
    expect(events.map((r) => r.actorKind)).toEqual([
      'MEMBER',
      'MEMBER',
      'USER',
    ]);
    for (const row of events)
      expect(row.changes).toMatchObject({
        versionId: e.file.versionId,
        newState: 'AUTHORIZED',
      });
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain(e.file.storageKey);
    expect(serialized).not.toContain(e.file.checksum);
  });
  it('destroys the acquired stream and dispatches no bytes when required Audit fails', async () => {
    const e = await f.evidence();
    await f.finalize(e.file);
    const source = Readable.from(f.bytes);
    jest
      .spyOn(f.storage, 'download')
      .mockResolvedValue(new StreamableFile(source));
    await f.rejectAudit('document.download.authorized', () =>
      e.applicant.client
        .get(
          `/api/v1/applicant/applications/${e.applicationId}/documents/${e.file.id}/content`,
        )
        .expect(500),
    );
    expect(source.destroyed).toBe(true);
    expect(
      (await f.events(e.listingId)).filter(
        (r) => r.action === 'document.download.authorized',
      ),
    ).toHaveLength(0);
  });
  it('reauthorizes membership after storage acquisition and fails closed on suspension', async () => {
    const e = await f.evidence();
    await f.finalize(e.file);
    const agent = f.workspaces[0].agents[0],
      client = await f.login(agent.userId),
      source = Readable.from(f.bytes);
    jest.spyOn(f.storage, 'download').mockImplementation(async () => {
      await f.db.change(f.workspaces[0].id, agent.id, 'SUSPENDED');
      return new StreamableFile(source);
    });
    try {
      await client
        .get(
          `/api/v1/provider/applications/${e.applicationId}/documents/${e.file.id}/content`,
        )
        .set('x-workspace-id', f.workspaces[0].id)
        .expect(404);
      expect(source.destroyed).toBe(true);
      expect(
        (await f.events(e.listingId)).filter(
          (r) => r.action === 'document.download.authorized',
        ),
      ).toHaveLength(0);
    } finally {
      await f.db.change(f.workspaces[0].id, agent.id, 'ACTIVE');
    }
  });
  it('retains historical available evidence after cancellation', async () => {
    const e = await f.evidence();
    await f.finalize(e.file);
    const owner = await f.login(f.workspaces[0].ownerUser);
    await owner
      .patch(
        `/api/v1/provider/applications/${e.applicationId}/document-requests/${e.request.id}/cancel`,
      )
      .set('x-workspace-id', f.workspaces[0].id)
      .expect(200);
    await e.applicant.client
      .get(
        `/api/v1/applicant/applications/${e.applicationId}/documents/${e.file.id}/content`,
      )
      .expect(200);
  });
  it('blocks unscoped and foreign document reads at FORCE RLS, and API worker commands', async () => {
    const e = await f.evidence();
    expect(
      (
        await f.db.applicationPool.query(
          'SELECT id FROM application_document_files',
        )
      ).rows,
    ).toEqual([]);
    await f.db.applicationRuntime.$transaction(async (tx) => {
      await installTenantContext(tx, f.workspaces[1].id);
      expect(
        await tx.applicationDocumentFile.findUnique({
          where: { id: e.file.id },
        }),
      ).toBeNull();
      expect(
        await tx.applicationDocumentRequest.findUnique({
          where: { id: e.request.id },
        }),
      ).toBeNull();
    });
    await expect(
      f.db.applicationPool.query(
        'SELECT finalize_document_worker_file($1,NULL,NULL,NULL,NULL)',
        [e.file.id],
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      f.db.applicationPool.query('SELECT * FROM document_worker_files(NULL)'),
    ).rejects.toMatchObject({ code: '42501' });
  });
  it('rejects API processing-field mutation and commits missing required evidence fail closed', async () => {
    const e = await f.evidence();
    await f.finalize(e.file);
    await expect(
      f.db.applicationRuntime.$transaction(async (tx) => {
        await installTenantContext(tx, f.workspaces[0].id);
        await tx.applicationDocumentFile.update({
          where: { id: e.file.id },
          data: { state: 'FAILED', failureReason: 'SCAN_FAILED' },
        });
      }),
    ).rejects.toThrow('Worker-only');
    await expect(
      f.db.applicationRuntime.$transaction(async (tx) => {
        await installTenantContext(tx, f.workspaces[0].id);
        await tx.applicationDocumentFile.update({
          where: { id: e.file.id },
          data: { reviewedAt: new Date() },
        });
      }),
    ).rejects.toThrow('Required audit');
    expect(
      await f.db.prisma.applicationDocumentFile.findUnique({
        where: { id: e.file.id },
      }),
    ).toMatchObject({ state: 'AVAILABLE', reviewedAt: null });
  });
  it('keeps dormant privacy records inaccessible to both runtime logins', async () => {
    const worker = new Pool({
      connectionString: f.worker.url,
      options: `-c search_path=${f.db.schema}`,
    });
    try {
      for (const table of [
        'audit_pseudonymization_directives',
        'audit_legal_hold_directives',
        'audit_retention_directives',
      ]) {
        await expect(
          f.db.applicationPool.query(`SELECT * FROM ${table}`),
        ).rejects.toMatchObject({ code: '42501' });
        await expect(
          worker.query(`SELECT * FROM ${table}`),
        ).rejects.toMatchObject({ code: '42501' });
      }
    } finally {
      await worker.end();
    }
  });
  it('rejects an excessive worker grant and refuses API credential startup', async () => {
    const worker = new Pool({
      connectionString: f.worker.url,
      options: `-c search_path=${f.db.schema}`,
    });
    await f.db.pool.query(`GRANT SELECT ON users TO "${f.worker.login}"`);
    try {
      await expect(assertDocumentWorkerRole(worker)).rejects.toThrow('Unsafe');
    } finally {
      await f.db.pool.query(`REVOKE SELECT ON users FROM "${f.worker.login}"`);
      await worker.end();
    }
    const previous = process.env['DOCUMENT_WORKER_DATABASE_URL'];
    process.env['DOCUMENT_WORKER_DATABASE_URL'] = f.db.applicationUrl;
    try {
      await expect(new DocumentWorkerDatabase().onModuleInit()).rejects.toThrow(
        'Unsafe',
      );
    } finally {
      if (previous === undefined)
        delete process.env['DOCUMENT_WORKER_DATABASE_URL'];
      else process.env['DOCUMENT_WORKER_DATABASE_URL'] = previous;
    }
  });
  it('refuses worker startup after an unrelated privileged function grant', async () => {
    const pool = new Pool({
      connectionString: f.worker.url,
      options: `-c search_path=${f.db.schema}`,
    });
    const helper =
      'open_human_audit_execution(uuid,uuid,integer,text,text,uuid,integer,uuid,jsonb)';
    try {
      await f.db.pool.query(
        `GRANT EXECUTE ON FUNCTION ${helper} TO "${f.worker.login}"`,
      );
      await expect(assertDocumentWorkerRole(pool)).rejects.toThrow('Unsafe');
    } finally {
      await f.db.pool.query(
        `REVOKE EXECUTE ON FUNCTION ${helper} FROM "${f.worker.login}"`,
      );
      await pool.end();
    }
  });
  it('rejects PUBLIC EXECUTE on a worker command for both runtime startup checks', async () => {
    const pool = new Pool({
      connectionString: f.worker.url,
      options: `-c search_path=${f.db.schema}`,
    });
    const helper = 'finalize_document_worker_file(uuid,text,text,text,text)';
    try {
      await f.db.pool.query(`GRANT EXECUTE ON FUNCTION ${helper} TO PUBLIC`);
      await expect(assertDocumentWorkerRole(pool)).rejects.toThrow('Unsafe');
      await expect(
        assertDocumentApiRole(f.db.applicationRuntime),
      ).rejects.toThrow('Unsafe');
    } finally {
      await f.db.pool.query(`REVOKE EXECUTE ON FUNCTION ${helper} FROM PUBLIC`);
      await pool.end();
    }
  });
});
