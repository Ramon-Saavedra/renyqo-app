import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { Logger, StreamableFile } from '@nestjs/common';
import { AuditDocumentFixture } from './audit-document.fixture';
import { ApplicationListingAccess } from '../src/listings/application-listing-access';
import {
  DocumentDownloadService,
  type DocumentHandoff,
} from '../src/application-documents/document-download.service';

jest.setTimeout(60000);
describe('Exact-version document transport and authority ordering', () => {
  const f = new AuditDocumentFixture();
  beforeAll(() => f.start(1));
  afterAll(() => f.stop());
  beforeEach(() => f.mockStorage());
  afterEach(() => jest.restoreAllMocks());
  const url = (e: Awaited<ReturnType<typeof f.evidence>>, id = e.file.id) =>
    `/api/v1/provider/applications/${e.applicationId}/documents/${id}/content`;
  it('rejects reassignment during preparation, disposes the stream, and uses the missing-resource response', async () => {
    const e = await f.evidence();
    await f.finalize(e.file);
    const w = f.workspaces[0],
      agent = await f.login(w.agents[0].userId),
      owner = await f.login(w.ownerUser);
    const source = Readable.from(f.bytes);
    jest.spyOn(f.storage, 'download').mockImplementationOnce(async () => {
      const listing = await f.db.prisma.listing.findUniqueOrThrow({
        where: { id: e.listingId },
      });
      await owner
        .patch(`/api/v1/provider/listings/${e.listingId}/responsibility`)
        .set('x-workspace-id', w.id)
        .send({
          targetMembershipId: w.agents[1].id,
          expectedListingRevision: listing.revision,
          commandId: randomUUID(),
        })
        .expect(200);
      return new StreamableFile(source);
    });
    const inaccessible = await agent
      .get(url(e))
      .set('x-workspace-id', w.id)
      .expect(404);
    const missing = await owner
      .get(url(e, randomUUID()))
      .set('x-workspace-id', w.id)
      .expect(404);
    expect(inaccessible.body).toEqual(missing.body);
    expect(source.destroyed).toBe(true);
    expect(
      (await f.events(e.listingId)).filter(
        (r) => r.action === 'document.download.authorized',
      ),
    ).toHaveLength(0);
    const assigned = await f.login(w.agents[1].userId);
    await assigned.get(url(e)).set('x-workspace-id', w.id).expect(200);
  });
  it('rejects session revocation committed during storage preparation', async () => {
    const e = await f.evidence();
    await f.finalize(e.file);
    const w = f.workspaces[0],
      agent = w.agents[0],
      client = await f.login(agent.userId),
      source = Readable.from(f.bytes);
    jest.spyOn(f.storage, 'download').mockImplementationOnce(async () => {
      await f.db.prisma.sessionAuthGrant.deleteMany({
        where: { userId: agent.userId },
      });
      return new StreamableFile(source);
    });
    await client.get(url(e)).set('x-workspace-id', w.id).expect(401);
    expect(source.destroyed).toBe(true);
    expect(
      (await f.events(e.listingId)).filter(
        (r) => r.action === 'document.download.authorized',
      ),
    ).toHaveLength(0);
  });
  it('rejects an exact-version change before final authorization', async () => {
    const e = await f.evidence();
    await f.finalize(e.file);
    const owner = await f.login(f.workspaces[0].ownerUser),
      source = Readable.from(f.bytes);
    jest.spyOn(f.storage, 'download').mockImplementationOnce(async () => {
      // Deployment authority simulates a changed canonical record; API DML is fenced.
      await f.db.prisma.applicationDocumentFile.update({
        where: { id: e.file.id },
        data: { versionId: 'changed', etag: 'changed' },
      });
      return new StreamableFile(source);
    });
    await owner
      .get(url(e))
      .set('x-workspace-id', f.workspaces[0].id)
      .expect(404);
    expect(source.destroyed).toBe(true);
    expect(
      (await f.events(e.listingId)).filter(
        (r) => r.action === 'document.download.authorized',
      ),
    ).toHaveLength(0);
  });
  it('preserves a committed grant when suspension commits before its synchronous transport enqueue', async () => {
    const e = await f.evidence();
    await f.finalize(e.file);
    const w = f.workspaces[0],
      agent = w.agents[0],
      client = await f.login(agent.userId);
    const boundary = f.app.get(ApplicationListingAccess),
      mutate = boundary.mutate.bind(boundary);
    let evidenceCommitted = false;
    jest.spyOn(boundary, 'mutate').mockImplementationOnce(async (...args) => {
      const result = await mutate(...args);
      evidenceCommitted = (await f.events(e.listingId)).some(
        (r) => r.action === 'document.download.authorized',
      );
      await f.db.change(w.id, agent.id, 'SUSPENDED');
      return result;
    });
    try {
      await client.get(url(e)).set('x-workspace-id', w.id).expect(200);
      expect(evidenceCommitted).toBe(true);
      await client.get(url(e)).set('x-workspace-id', w.id).expect(404);
      expect(
        (await f.events(e.listingId)).filter(
          (r) => r.action === 'document.download.authorized',
        ),
      ).toHaveLength(1);
    } finally {
      await f.db.change(w.id, agent.id, 'ACTIVE');
    }
  });
  it('enforces the synchronous callback contract and disposes transport failures after a committed grant', async () => {
    const e = await f.evidence();
    await f.finalize(e.file);
    const downloads = f.app.get(DocumentDownloadService),
      authority = await f.db.session(e.applicant.id);
    // @ts-expect-error A native async function cannot be a synchronous handoff.
    const asyncHandoff: DocumentHandoff = async () => {
      await Promise.resolve();
      return undefined;
    };
    // @ts-expect-error Promise-returning ordinary functions are forbidden too.
    const promiseHandoff: DocumentHandoff = () => Promise.resolve(undefined);
    const prepared = jest.spyOn(f.storage, 'download');
    await expect(
      downloads.download(
        e.applicationId,
        e.file.id,
        authority,
        'applicant',
        asyncHandoff,
      ),
    ).rejects.toThrow('synchronous');
    expect(prepared).not.toHaveBeenCalled();
    const source = Readable.from(f.bytes);
    jest
      .spyOn(f.storage, 'download')
      .mockResolvedValueOnce(new StreamableFile(source));
    await expect(
      downloads.download(
        e.applicationId,
        e.file.id,
        authority,
        'applicant',
        promiseHandoff,
      ),
    ).rejects.toThrow('return undefined');
    expect(source.destroyed).toBe(true);
    expect(
      (await f.events(e.listingId)).filter(
        (r) => r.action === 'document.download.authorized',
      ),
    ).toHaveLength(1);
  });
  it('sanitizes required Audit failures in HTTP and logs and destroys the prepared stream', async () => {
    const e = await f.evidence();
    await f.finalize(e.file);
    const source = Readable.from(f.bytes),
      logs = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    jest
      .spyOn(f.storage, 'download')
      .mockResolvedValueOnce(new StreamableFile(source));
    await f.db.pool
      .query(`CREATE FUNCTION transport_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'SELECT private_session secret-audit-123';END$$;
      CREATE TRIGGER transport_audit_failure BEFORE INSERT ON audit_events FOR EACH ROW WHEN(NEW.action='document.download.authorized') EXECUTE FUNCTION transport_audit_failure()`);
    try {
      const response = await e.applicant.client
        .get(
          `/api/v1/applicant/applications/${e.applicationId}/documents/${e.file.id}/content`,
        )
        .expect(500);
      expect(response.body).toEqual({
        statusCode: 500,
        message: 'Internal server error',
      });
      const recorded = logs.mock.calls
        .flat()
        .map((v) => (v instanceof Error ? v.stack : String(v)))
        .join('\n');
      expect(recorded).not.toContain('secret-audit-123');
      expect(recorded).not.toContain('SELECT private_session');
      expect(source.destroyed).toBe(true);
      expect(
        (await f.events(e.listingId)).filter(
          (r) => r.action === 'document.download.authorized',
        ),
      ).toHaveLength(0);
    } finally {
      await f.db.pool.query(
        'DROP TRIGGER transport_audit_failure ON audit_events;DROP FUNCTION transport_audit_failure()',
      );
    }
  });
});
