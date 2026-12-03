import { AuditDocumentFixture } from './audit-document.fixture';

jest.setTimeout(60000);
describe('Bounded terminal upload recovery outcomes', () => {
  const f = new AuditDocumentFixture();
  beforeAll(() => f.start(1));
  afterAll(() => f.stop());
  beforeEach(() => f.mockStorage());
  afterEach(() => jest.restoreAllMocks());
  it('pins a PUT completed after cancellation without resurrecting or reporting a submission', async () => {
    const e = await f.evidence(),
      w = f.workspaces[0],
      owner = await f.login(w.ownerUser);
    await owner
      .post(
        `/api/v1/provider/applications/${e.applicationId}/document-requests`,
      )
      .set('x-workspace-id', w.id)
      .send({ requests: [{ type: 'SCHUFA' }] })
      .expect(201);
    const request =
      await f.db.prisma.applicationDocumentRequest.findFirstOrThrow({
        where: { applicationId: e.applicationId, type: 'SCHUFA' },
      });
    jest.spyOn(f.storage, 'put').mockImplementationOnce(async () => {
      await owner
        .patch(
          `/api/v1/provider/applications/${e.applicationId}/document-requests/${request.id}/cancel`,
        )
        .set('x-workspace-id', w.id)
        .expect(200);
      return { versionId: 'cancelled-put', etag: 'cancelled-etag' };
    });
    await e.applicant.client
      .post(
        `/api/v1/applicant/applications/${e.applicationId}/document-requests/${request.id}/document`,
      )
      .attach('file', f.bytes, {
        filename: 'private.pdf',
        contentType: 'application/pdf',
      })
      .expect(409);
    const file = await f.db.prisma.applicationDocumentFile.findFirstOrThrow({
      where: { requestId: request.id },
    });
    expect(file).toMatchObject({
      state: 'FAILED',
      failureReason: 'REQUIREMENT_CANCELLED',
      versionId: null,
    });
    await f.db.prisma.applicationDocumentFile.update({
      where: { id: file.id },
      data: { recoverAfter: new Date(0) },
    });
    const snapshot = (await f.worker.database.files(null)).find(
      (row) => row.id === file.id,
    )!;
    expect(snapshot).toBeDefined();
    jest.spyOn(f.storage, 'recoverVersion').mockResolvedValueOnce({
      ...snapshot,
      versionId: 'cancelled-put',
      etag: 'cancelled-etag',
    });
    const scan = jest.spyOn(f.storage, 'evidence');
    scan.mockClear();
    const before =
      await f.db.prisma.applicationDocumentRequest.findUniqueOrThrow({
        where: { id: request.id },
      });
    await f.finalizer.recover(snapshot);
    expect(scan).not.toHaveBeenCalled();
    expect(
      await f.db.prisma.applicationDocumentFile.findUnique({
        where: { id: file.id },
      }),
    ).toMatchObject({
      state: 'FAILED',
      failureReason: 'REQUIREMENT_CANCELLED',
      versionId: 'cancelled-put',
      availableAt: null,
    });
    expect(
      await f.db.prisma.applicationDocumentRequest.findUnique({
        where: { id: request.id },
      }),
    ).toEqual(before);
    expect(
      await f.db.prisma.applicationActivity.count({
        where: { applicationId: e.applicationId, type: 'DOCUMENT_UPLOADED' },
      }),
    ).toBe(0);
    expect(
      (await f.events(e.listingId)).filter(
        (row) => row.action === 'document.upload.attached',
      ),
    ).toHaveLength(1);
  });
  it('backs off invalid metadata on a terminal attempt instead of monopolizing recovery batches', async () => {
    const e = await f.evidence();
    const file = await f.db.prisma.applicationDocumentFile.update({
      where: { id: e.file.id },
      data: {
        state: 'FAILED',
        failureReason: 'STORAGE_FAILED',
        versionId: null,
        etag: null,
        recoverAfter: new Date(0),
      },
    });
    jest.spyOn(f.storage, 'recoverVersion').mockResolvedValueOnce(null);
    await f.finalizer.recover(file);
    expect(
      (await f.worker.database.files(null)).some((row) => row.id === file.id),
    ).toBe(false);
    expect(
      await f.db.prisma.applicationDocumentFile.findUnique({
        where: { id: file.id },
      }),
    ).toMatchObject({ state: 'FAILED', versionId: null });
  });
  it('does not discover or bind terminal objects outside the attempt window', async () => {
    const e = await f.evidence();
    const file = await f.db.prisma.applicationDocumentFile.update({
      where: { id: e.file.id },
      data: {
        state: 'FAILED',
        failureReason: 'REQUIREMENT_CANCELLED',
        versionId: null,
        etag: null,
        expiresAt: new Date(0),
        recoverAfter: new Date(0),
      },
    });
    const discover = jest.spyOn(f.storage, 'recoverVersion');
    await f.finalizer.recover(file);
    expect(discover).not.toHaveBeenCalled();
    expect(
      (await f.worker.database.files(null)).some((row) => row.id === file.id),
    ).toBe(false);
    await f.worker.database.finalize(
      file.id,
      'late-version',
      'late-etag',
      null,
      null,
    );
    expect(
      await f.db.prisma.applicationDocumentFile.findUnique({
        where: { id: file.id },
      }),
    ).toMatchObject({ state: 'FAILED', versionId: null });
    expect(
      (await f.events(e.listingId)).filter(
        (row) =>
          row.action === 'document.upload.attached' ||
          row.action === 'document.processing.available',
      ),
    ).toHaveLength(0);
  });
});
