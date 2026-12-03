import { DocumentRecoveryService } from '../src/application-documents/worker/document-recovery.service';
import { randomUUID } from 'node:crypto';
import { AuditDocumentFixture } from './audit-document.fixture';

jest.setTimeout(60000);
describe('Slice 5 verification and processing Audit under real API/worker logins', () => {
  const f = new AuditDocumentFixture();
  beforeAll(() => f.start());
  afterAll(() => f.stop());
  beforeEach(() => f.mockStorage());
  afterEach(() => jest.restoreAllMocks());
  it('records exact processing evidence as SYSTEM once under duplicate delivery concurrency', async () => {
    const e = await f.evidence();
    await Promise.all([
      f.finalize(e.file),
      f.finalize(e.file),
      f.finalize(e.file),
    ]);
    const rows = (await f.events(e.listingId)).filter(
      (r) => r.action === 'document.processing.available',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorKind: 'SYSTEM',
      systemPurpose: 'DOCUMENT_PROCESSING',
      source: 'DOMAIN_WORKER',
      resourceId: e.file.id,
      changes: { versionId: e.file.versionId },
    });
    expect(await f.db.prisma.auditDocumentEffect.count()).toBe(0);
  });
  it('rolls back availability and canonical activity when required Audit persistence fails', async () => {
    const e = await f.evidence();
    await f.rejectAudit('document.processing.available', async () => {
      await expect(f.finalize(e.file)).rejects.toThrow(
        'Injected document audit failure',
      );
    });
    expect(
      await f.db.prisma.applicationDocumentFile.findUnique({
        where: { id: e.file.id },
      }),
    ).toMatchObject({ state: 'PROCESSING' });
    expect(
      await f.db.prisma.applicationActivity.count({
        where: { applicationId: e.applicationId, type: 'DOCUMENT_UPLOADED' },
      }),
    ).toBe(0);
    await f.finalize(e.file);
    expect(
      (await f.events(e.listingId)).filter(
        (r) => r.action === 'document.processing.available',
      ),
    ).toHaveLength(1);
  });
  it('keeps decisions/receipts authoritative and does not append on replay', async () => {
    const e = await f.evidence();
    await f.finalize(e.file);
    const owner = await f.login(f.workspaces[0].ownerUser);
    const key = randomUUID(),
      url = `/api/v1/provider/applications/${e.applicationId}/verification-commands`;
    const command = {
      operation: 'DECIDE',
      requestId: e.request.id,
      expectedRevision: 1,
      decision: 'SATISFIED',
      evidenceFileId: e.file.id,
      expectedDecisionId: null,
    };
    const send = () =>
      owner
        .post(url)
        .set('x-workspace-id', f.workspaces[0].id)
        .set('Idempotency-Key', key)
        .send(command);
    const first = await send().expect(200);
    const second = await send().expect(200);
    expect(second.body).toEqual(first.body);
    expect(
      await f.db.prisma.verificationDecision.count({
        where: { applicationId: e.applicationId },
      }),
    ).toBe(1);
    const rows = (await f.events(e.listingId)).filter(
      (r) => r.action === 'verification.decision.recorded',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorKind: 'MEMBER',
      actorMembershipId: f.workspaces[0].owner,
    });
  });
  it('rolls back decisions and receipts together on Audit failure', async () => {
    const e = await f.evidence();
    await f.finalize(e.file);
    const owner = await f.login(f.workspaces[0].ownerUser);
    await f.rejectAudit('verification.decision.recorded', () =>
      owner
        .post(
          `/api/v1/provider/applications/${e.applicationId}/verification-commands`,
        )
        .set('x-workspace-id', f.workspaces[0].id)
        .set('Idempotency-Key', randomUUID())
        .send({
          operation: 'DECIDE',
          requestId: e.request.id,
          expectedRevision: 1,
          decision: 'WAIVED',
          evidenceFileId: null,
          expectedDecisionId: null,
        })
        .expect(500),
    );
    expect(
      await f.db.prisma.verificationDecision.count({
        where: { applicationId: e.applicationId },
      }),
    ).toBe(0);
    expect(
      await f.db.prisma.verificationCommandReceipt.count({
        where: { applicationId: e.applicationId },
      }),
    ).toBe(0);
  });
  it('records new requirements and cancellations with stable MEMBER attribution', async () => {
    const e = await f.evidence(),
      owner = await f.login(f.workspaces[0].ownerUser);
    const base = `/api/v1/provider/applications/${e.applicationId}`;
    await owner
      .post(`${base}/document-requests`)
      .set('x-workspace-id', f.workspaces[0].id)
      .send({ requests: [{ type: 'SCHUFA' }] })
      .expect(201);
    await owner
      .patch(`${base}/document-requests/${e.request.id}/cancel`)
      .set('x-workspace-id', f.workspaces[0].id)
      .expect(200);
    const actions = (await f.events(e.listingId)).map((r) => r.action);
    expect(actions).toContain('verification.requirement.requested');
    expect(actions).toContain('verification.requirement.cancelled');
    expect(actions).toContain('document.processing.failed');
  });
  it('recovers an unattached exact version without relying on applicant authority', async () => {
    const e = await f.evidence();
    const pending = await f.db.prisma.applicationDocumentFile.update({
      where: { id: e.file.id },
      data: { versionId: null, etag: null },
    });
    jest.spyOn(f.storage, 'recoverVersion').mockResolvedValue({
      ...pending,
      versionId: 'recovered-version',
      etag: 'recovered-etag',
    });
    await f.finalizer.recover(pending);
    expect(
      await f.db.prisma.applicationDocumentFile.findUnique({
        where: { id: pending.id },
      }),
    ).toMatchObject({ state: 'AVAILABLE', versionId: 'recovered-version' });
    expect(
      (await f.events(e.listingId)).filter(
        (r) => r.action === 'document.upload.attached',
      ),
    ).toHaveLength(1);
  });
  it('expires unattached attempts without a storage request', async () => {
    const e = await f.evidence();
    const pending = await f.db.prisma.applicationDocumentFile.update({
      where: { id: e.file.id },
      data: { versionId: null, etag: null, expiresAt: new Date(0) },
    });
    const recover = jest
      .spyOn(f.storage, 'recoverVersion')
      .mockRejectedValue(new Error('must not fetch expired object'));
    await f.finalizer.recover(pending);
    expect(recover).not.toHaveBeenCalled();
    expect(
      await f.db.prisma.applicationDocumentFile.findUnique({
        where: { id: pending.id },
      }),
    ).toMatchObject({ state: 'FAILED', failureReason: 'PROCESSING_TIMEOUT' });
  });
  it('backs off storage failures with worker authority so overdue recovery can progress', async () => {
    const e = await f.evidence();
    await f.db.prisma.applicationDocumentFile.update({
      where: { id: e.file.id },
      data: { recoverAfter: new Date(0) },
    });
    jest
      .spyOn(f.storage, 'evidence')
      .mockRejectedValue(new Error('storage unavailable'));
    await new DocumentRecoveryService(f.worker.database, f.finalizer).run();
    const current = await f.db.prisma.applicationDocumentFile.findUniqueOrThrow(
      { where: { id: e.file.id } },
    );
    expect(current.state).toBe('PROCESSING');
    expect(current.recoverAfter.getTime()).toBeGreaterThan(Date.now());
    expect(
      (await f.worker.database.files(null)).some((row) => row.id === e.file.id),
    ).toBe(false);
  });
});
