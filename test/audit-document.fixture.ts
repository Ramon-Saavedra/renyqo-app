import { StreamableFile } from '@nestjs/common';
import { Readable } from 'node:stream';
import { AuditLifecycleFixture } from './audit-lifecycle.fixture';
import { DocumentWorkerFixture } from './document-worker.fixture';
import { ApplicationDocumentStorageService } from '../src/application-documents/application-document-storage.service';
import { ApplicationDocumentFinalizationService } from '../src/application-documents/application-document-finalization.service';
import { createDocumentEvidenceFixture } from './document-requirement-fixture';

export class AuditDocumentFixture extends AuditLifecycleFixture {
  readonly worker = new DocumentWorkerFixture(this.db);
  readonly bytes = Buffer.from('%PDF-1.4\n%%EOF');
  private environment!: NodeJS.ProcessEnv;
  storage!: ApplicationDocumentStorageService;
  finalizer!: ApplicationDocumentFinalizationService;
  override async start(count = 2) {
    this.environment = { ...process.env };
    Object.assign(process.env, {
      DOCUMENTS_S3_BUCKET: 'slice5-test',
      DOCUMENTS_AWS_ACCOUNT_ID: '111122223333',
      DOCUMENTS_GUARDDUTY_PLAN_ARN:
        'arn:aws:guardduty:eu-central-1:111122223333:malware-protection-plan/test',
    });
    await super.start(count);
    await this.worker.start();
    this.storage = this.app.get(ApplicationDocumentStorageService);
    this.finalizer = new ApplicationDocumentFinalizationService(
      this.worker.database,
      this.storage,
    );
  }
  mockStorage() {
    jest.spyOn(this.storage, 'put').mockImplementation((file) =>
      Promise.resolve({
        versionId: `version-${file.id}`,
        etag: 'etag',
      }),
    );
    jest.spyOn(this.storage, 'evidence').mockResolvedValue('CLEAN');
    jest
      .spyOn(this.storage, 'download')
      .mockImplementation(() =>
        Promise.resolve(new StreamableFile(Readable.from(this.bytes))),
      );
  }
  async evidence() {
    const listingId = await this.published();
    const applicant = await this.applicant();
    const response = await applicant.client
      .post(`/api/v1/listings/${listingId}/apply`)
      .expect(201);
    const applicationId = (response.body as { id: string }).id;
    const { request, file } = await createDocumentEvidenceFixture(
      this.db.prisma,
      {
        data: {
          applicationId,
          type: 'INCOME_PROOF',
          round: 1,
          definitionKey: 'INCOME_PROOF',
        },
        bucket: 'slice5-test',
        state: 'PROCESSING',
        now: new Date(),
      },
    );
    const bound = await this.db.prisma.applicationDocumentFile.update({
      where: { id: file!.id },
      data: { versionId: 'bound-version', etag: 'bound-etag' },
    });
    return { listingId, applicant, applicationId, request, file: bound };
  }
  async finalize(
    file: Awaited<ReturnType<AuditDocumentFixture['evidence']>>['file'],
  ) {
    await this.finalizer.process({
      bucket: file.bucket,
      key: file.storageKey,
      versionId: file.versionId!,
      etag: file.etag!,
      occurredAt: new Date(),
      verdict: 'COMPLETED/NO_THREATS_FOUND',
      clean: true,
    });
  }
  async rejectAudit<T>(action: string, work: () => Promise<T>) {
    if (!/^[a-z_.]+$/.test(action)) throw new Error('Unsafe test action');
    await this.db.pool
      .query(`CREATE FUNCTION fail_document_audit() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'Injected document audit failure';END$$;
      CREATE TRIGGER fail_document_audit BEFORE INSERT ON audit_events FOR EACH ROW WHEN(NEW.action='${action}') EXECUTE FUNCTION fail_document_audit()`);
    try {
      return await work();
    } finally {
      await this.db.pool.query(
        'DROP TRIGGER fail_document_audit ON audit_events;DROP FUNCTION fail_document_audit()',
      );
    }
  }
  override async stop() {
    try {
      await this.worker.stop();
    } finally {
      await super.stop();
    }
    for (const key of [
      'DOCUMENTS_S3_BUCKET',
      'DOCUMENTS_AWS_ACCOUNT_ID',
      'DOCUMENTS_GUARDDUTY_PLAN_ARN',
    ]) {
      if (this.environment[key] === undefined) delete process.env[key];
      else process.env[key] = this.environment[key];
    }
  }
}
