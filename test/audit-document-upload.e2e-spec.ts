import { AuditDocumentFixture } from './audit-document.fixture';

jest.setTimeout(60000);
describe('Slice 5 upload and review required Audit', () => {
  const f = new AuditDocumentFixture();
  beforeAll(() => f.start());
  afterAll(() => f.stop());
  beforeEach(() => f.mockStorage());
  afterEach(() => jest.restoreAllMocks());
  async function uploadTarget() {
    const e = await f.evidence(),
      owner = await f.login(f.workspaces[0].ownerUser);
    await owner
      .post(
        `/api/v1/provider/applications/${e.applicationId}/document-requests`,
      )
      .set('x-workspace-id', f.workspaces[0].id)
      .send({ requests: [{ type: 'SCHUFA' }] })
      .expect(201);
    const request =
      await f.db.prisma.applicationDocumentRequest.findFirstOrThrow({
        where: { applicationId: e.applicationId, type: 'SCHUFA' },
      });
    const upload = () =>
      e.applicant.client
        .post(
          `/api/v1/applicant/applications/${e.applicationId}/document-requests/${request.id}/document`,
        )
        .attach('file', f.bytes, {
          filename: 'private-person-name.pdf',
          contentType: 'application/pdf',
        });
    return { ...e, owner, request, upload };
  }
  it('records upload start and immutable version attachment under applicant authority', async () => {
    const e = await uploadTarget();
    await e.upload().expect(201);
    const events = (await f.events(e.listingId)).filter((r) =>
      r.action.startsWith('document.upload.'),
    );
    expect(events.map((r) => r.action)).toEqual([
      'document.upload.started',
      'document.upload.attached',
    ]);
    expect(
      events.every(
        (r) => r.actorKind === 'USER' && r.actorUserId === e.applicant.id,
      ),
    ).toBe(true);
    expect(JSON.stringify(events)).not.toContain('private-person-name');
    expect(await f.db.prisma.auditDocumentEffect.count()).toBe(0);
  });
  it('records storage failure in an authorized transaction and preserves retry evidence', async () => {
    const e = await uploadTarget();
    jest
      .spyOn(f.storage, 'put')
      .mockRejectedValueOnce(new Error('storage failed'));
    await e.upload().expect(503);
    expect(
      await f.db.prisma.applicationDocumentFile.findFirst({
        where: { requestId: e.request.id },
      }),
    ).toMatchObject({ state: 'FAILED', failureReason: 'STORAGE_FAILED' });
    expect(
      (await f.events(e.listingId)).filter(
        (r) => r.action === 'document.upload.failed',
      ),
    ).toHaveLength(1);
  });
  it('does not send bytes to storage if required upload-start evidence fails', async () => {
    const e = await uploadTarget();
    const put = jest.spyOn(f.storage, 'put');
    await f.rejectAudit('document.upload.started', () =>
      e.upload().expect(500),
    );
    expect(put).not.toHaveBeenCalled();
    expect(
      await f.db.prisma.applicationDocumentFile.count({
        where: { requestId: e.request.id },
      }),
    ).toBe(0);
  });
  it('recovers a successful PUT whose attachment Audit transaction rolled back', async () => {
    const e = await uploadTarget();
    await f.rejectAudit('document.upload.attached', () =>
      e.upload().expect(500),
    );
    const file = await f.db.prisma.applicationDocumentFile.findFirstOrThrow({
      where: { requestId: e.request.id },
    });
    expect(file.versionId).toBeNull();
    jest
      .spyOn(f.storage, 'recoverVersion')
      .mockResolvedValue({ ...file, versionId: 'recovered-put', etag: 'etag' });
    await f.finalizer.recover({ ...file, recoverAfter: new Date(0) });
    expect(
      await f.db.prisma.applicationDocumentFile.findUnique({
        where: { id: file.id },
      }),
    ).toMatchObject({ state: 'AVAILABLE', versionId: 'recovered-put' });
  });
  it('appends acknowledgement once and rolls it back when required Audit fails', async () => {
    const e = await f.evidence();
    await f.finalize(e.file);
    const owner = await f.login(f.workspaces[0].ownerUser);
    const review = () =>
      owner
        .post(
          `/api/v1/provider/applications/${e.applicationId}/documents/${e.file.id}/review`,
        )
        .set('x-workspace-id', f.workspaces[0].id)
        .send({ status: 'REVIEWED' });
    await f.rejectAudit('document.reviewed', () => review().expect(500));
    expect(
      await f.db.prisma.applicationDocumentFile.findUnique({
        where: { id: e.file.id },
      }),
    ).toMatchObject({ reviewedAt: null });
    await review().expect(201);
    await review().expect(201);
    expect(
      (await f.events(e.listingId)).filter(
        (r) => r.action === 'document.reviewed',
      ),
    ).toHaveLength(1);
    expect(
      await f.db.prisma.applicationActivity.count({
        where: { applicationId: e.applicationId, type: 'DOCUMENT_REVIEWED' },
      }),
    ).toBe(1);
  });
  it('binds a lost PUT response to its failed attempt without resurrecting it', async () => {
    const e = await uploadTarget();
    jest
      .spyOn(f.storage, 'put')
      .mockRejectedValueOnce(new Error('PUT response lost'));
    await e.upload().expect(503);
    const failed = await f.db.prisma.applicationDocumentFile.findFirstOrThrow({
      where: { requestId: e.request.id },
    });
    await f.db.prisma.applicationDocumentFile.update({
      where: { id: failed.id },
      data: { recoverAfter: new Date(0) },
    });
    const snapshot = (await f.worker.database.files(null)).find(
      (row) => row.id === failed.id,
    )!;
    expect(snapshot).toBeDefined();
    jest.spyOn(f.storage, 'recoverVersion').mockResolvedValue({
      ...snapshot,
      versionId: 'lost-response-version',
      etag: 'etag',
    });
    await f.finalizer.recover(snapshot);
    expect(
      await f.db.prisma.applicationDocumentFile.findUnique({
        where: { id: failed.id },
      }),
    ).toMatchObject({
      state: 'FAILED',
      failureReason: 'STORAGE_FAILED',
      versionId: 'lost-response-version',
    });
    expect(
      (await f.worker.database.files(null)).some((row) => row.id === failed.id),
    ).toBe(false);
    await e.upload().expect(201);
  });
});
