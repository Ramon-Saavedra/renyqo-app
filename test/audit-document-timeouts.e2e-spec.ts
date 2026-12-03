import type { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { SQSClient, DeleteMessageCommand } from '@aws-sdk/client-sqs';
import { DocumentQueueService } from '../src/application-documents/worker/document-queue.service';
import { DocumentRecoveryService } from '../src/application-documents/worker/document-recovery.service';
import { ApplicationDocumentConfigService } from '../src/application-documents/application-document-config.service';
import { AuditDocumentFixture } from './audit-document.fixture';

jest.setTimeout(60000);
describe('Bounded document worker database execution', () => {
  const f = new AuditDocumentFixture();
  let pool: Pool;
  beforeAll(async () => {
    await f.start(1);
    // Test the actual configured pool, without adding a raw-SQL runtime API.
    pool = (f.worker.database as unknown as { pool: Pool }).pool;
  });
  afterAll(() => f.stop());
  beforeEach(() => f.mockStorage());
  afterEach(() => jest.restoreAllMocks());
  it('times out a canonical listing lock, rolls back, then retries on a reusable pool', async () => {
    const e = await f.evidence();
    const lock = await f.db.pool.connect();
    try {
      await lock.query('BEGIN');
      await lock.query('SELECT id FROM listings WHERE id=$1 FOR UPDATE', [
        e.listingId,
      ]);
      const start = Date.now();
      await expect(f.finalize(e.file)).rejects.toMatchObject({ code: '55P03' });
      expect(Date.now() - start).toBeLessThan(8000);
      expect(
        await f.db.prisma.applicationDocumentFile.findUnique({
          where: { id: e.file.id },
        }),
      ).toMatchObject({ state: 'PROCESSING', availableAt: null });
      expect(
        (await f.events(e.listingId)).filter(
          (r) => r.action === 'document.processing.available',
        ),
      ).toHaveLength(0);
      expect(
        await f.db.prisma.applicationActivity.count({
          where: { applicationId: e.applicationId, type: 'DOCUMENT_UPLOADED' },
        }),
      ).toBe(0);
    } finally {
      await lock.query('ROLLBACK');
      lock.release();
    }
    await f.finalize(e.file);
    expect((await f.worker.database.files(e.file.storageKey))[0].state).toBe(
      'AVAILABLE',
    );
    expect(
      (await f.events(e.listingId)).filter(
        (r) => r.action === 'document.processing.available',
      ),
    ).toHaveLength(1);
  });
  it('cancels a slow statement without publishing partial state and succeeds after the cause is removed', async () => {
    const e = await f.evidence();
    await f.db.prisma.applicationDocumentFile.update({
      where: { id: e.file.id },
      data: { versionId: null, etag: null },
    });
    await f.db.pool
      .query(`CREATE FUNCTION slow_document_command() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN PERFORM pg_sleep(11);RETURN NEW;END$$;
      CREATE TRIGGER slow_document_command BEFORE UPDATE ON application_document_files FOR EACH ROW WHEN(NEW.id='${e.file.id}' AND NEW.state='available') EXECUTE FUNCTION slow_document_command()`);
    try {
      await expect(
        f.worker.database.finalize(
          e.file.id,
          'timeout-version',
          'timeout-etag',
          'COMPLETED/NO_THREATS_FOUND',
          'CLEAN',
        ),
      ).rejects.toMatchObject({ code: '57014' });
      expect(
        (await f.worker.database.files(e.file.storageKey))[0],
      ).toMatchObject({
        state: 'PROCESSING',
        availableAt: null,
        versionId: null,
        etag: null,
      });
      expect(
        (await f.events(e.listingId)).filter(
          (r) => r.action === 'document.processing.available',
        ),
      ).toHaveLength(0);
    } finally {
      await f.db.pool.query(
        'DROP TRIGGER slow_document_command ON application_document_files;DROP FUNCTION slow_document_command()',
      );
    }
    await f.worker.database.finalize(
      e.file.id,
      'timeout-version',
      'timeout-etag',
      'COMPLETED/NO_THREATS_FOUND',
      'CLEAN',
    );
    expect((await f.worker.database.files(e.file.storageKey))[0].state).toBe(
      'AVAILABLE',
    );
  });
  it('bounds pool acquisition when every connection is occupied and recovers after release', async () => {
    const clients = await Promise.all(
      Array.from({ length: 4 }, () => pool.connect()),
    );
    try {
      const start = Date.now();
      await expect(f.worker.database.files(null)).rejects.toThrow(/timeout/i);
      expect(Date.now() - start).toBeLessThan(8000);
    } finally {
      clients.forEach((c) => c.release());
    }
    await expect(f.worker.database.files(null)).resolves.toBeDefined();
  });
  it('never acknowledges a delivery whose real PostgreSQL command timed out', async () => {
    const e = await f.evidence();
    const key = `documents/${randomUUID()}/${e.file.id}`;
    await f.db.prisma.applicationDocumentFile.update({
      where: { id: e.file.id },
      data: { storageKey: key },
    });
    const config = new ApplicationDocumentConfigService(
      new ConfigService({
        DOCUMENTS_S3_BUCKET: 'slice5-test',
        DOCUMENTS_AWS_ACCOUNT_ID: '111122223333',
        DOCUMENTS_GUARDDUTY_PLAN_ARN:
          'arn:aws:guardduty:eu-central-1:111122223333:malware-protection-plan/test',
        DOCUMENTS_SCAN_QUEUE_URL:
          'https://sqs.eu-central-1.amazonaws.com/111122223333/test',
      }),
    );
    const send = jest
      .spyOn(SQSClient.prototype, 'send')
      .mockReturnValue(Promise.resolve({}) as never);
    const process = jest.spyOn(f.finalizer, 'process');
    const queue = new DocumentQueueService(
      config,
      f.finalizer,
      new DocumentRecoveryService(f.worker.database, f.finalizer),
    );
    const message = {
      ReceiptHandle: 'receipt',
      Body: JSON.stringify({
        version: '0',
        id: randomUUID(),
        source: 'aws.guardduty',
        account: config.account,
        region: config.region,
        resources: [config.planArn],
        time: new Date().toISOString(),
        'detail-type': 'GuardDuty Malware Protection Object Scan Result',
        detail: {
          schemaVersion: '1.0',
          resourceType: 'S3_OBJECT',
          scanStatus: 'COMPLETED',
          s3ObjectDetails: {
            bucketName: config.bucket,
            objectKey: key,
            versionId: e.file.versionId,
            eTag: e.file.etag,
          },
          scanResultDetails: { scanResultStatus: 'NO_THREATS_FOUND' },
        },
      }),
    };
    const lock = await f.db.pool.connect();
    try {
      await lock.query('BEGIN');
      await lock.query('SELECT id FROM listings WHERE id=$1 FOR UPDATE', [
        e.listingId,
      ]);
      await queue.consume(message);
      expect(process).toHaveBeenCalledTimes(1);
      expect(send).not.toHaveBeenCalled();
    } finally {
      await lock.query('ROLLBACK');
      lock.release();
    }
    try {
      await queue.consume(message);
      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0][0]).toBeInstanceOf(DeleteMessageCommand);
      expect((await f.worker.database.files(key))[0].state).toBe('AVAILABLE');
    } finally {
      queue.onModuleDestroy();
    }
  });
  it('drains an in-flight database operation and closes idempotently', async () => {
    const client = await pool.connect();
    const pending = client
      .query('SELECT pg_sleep(0.1)')
      .finally(() => client.release());
    await f.worker.database.onModuleDestroy();
    await expect(pending).resolves.toBeDefined();
    await expect(f.worker.database.files(null)).rejects.toThrow(
      /after calling end/,
    );
    await expect(f.worker.database.onModuleDestroy()).resolves.toBeUndefined();
  });
});
