import { Injectable, Logger } from '@nestjs/common';
import type { ApplicationDocumentFile } from '../generated/prisma/client';
import { ApplicationDocumentStorageService } from './application-document-storage.service';
import { DocumentWorkerDatabase } from './worker/document-worker.database';

export type DocumentScanVerdict = {
  bucket: string;
  key: string;
  versionId: string;
  etag: string;
  occurredAt: Date;
  verdict: string;
  clean: boolean;
};

@Injectable()
export class ApplicationDocumentFinalizationService {
  private readonly logger = new Logger(
    ApplicationDocumentFinalizationService.name,
  );
  constructor(
    private readonly database: DocumentWorkerDatabase,
    private readonly storage: ApplicationDocumentStorageService,
  ) {}
  async process(verdict: DocumentScanVerdict): Promise<void> {
    const [file] = await this.database.files(verdict.key);
    if (!file || file.bucket !== verdict.bucket) return;
    if (!file.versionId && file.state === 'PROCESSING')
      throw new Error('Upload version is not recorded yet');
    if (
      file.versionId !== verdict.versionId ||
      verdict.occurredAt.getTime() < file.createdAt.getTime() - 1000 ||
      verdict.occurredAt.getTime() > Date.now() + 60_000
    ) {
      this.logger.warn({ signal: 'STALE_SCAN_EVENT', documentId: file.id });
      return;
    }
    const evidence =
      verdict.clean &&
      file.state === 'PROCESSING' &&
      Date.now() < file.expiresAt.getTime()
        ? await this.storage.evidence(file)
        : null;
    await this.complete(
      file,
      verdict.versionId,
      verdict.etag,
      verdict.verdict,
      verdict.clean ? evidence : 'UNSAFE',
    );
    if (verdict.clean && evidence === 'PENDING')
      throw new Error('Clean scan tag is not confirmed yet');
  }
  async recover(file: ApplicationDocumentFile): Promise<void> {
    const unattachedFailure =
      file.state === 'FAILED' &&
      [
        'STORAGE_FAILED',
        'REQUIREMENT_CANCELLED',
        'SUPERSEDED',
        'APPLICATION_UNAVAILABLE',
      ].includes(file.failureReason ?? '') &&
      !file.versionId;
    if (
      (!unattachedFailure && file.state !== 'PROCESSING') ||
      file.recoverAfter.getTime() > Date.now()
    )
      return;
    if (file.expiresAt.getTime() <= Date.now()) {
      if (!unattachedFailure)
        await this.complete(file, file.versionId, file.etag, null, null);
      return;
    }
    const bound = file.versionId
      ? file
      : await this.storage.recoverVersion(file);
    if (unattachedFailure) {
      if (!bound?.versionId) {
        await this.database.defer(file.id);
        return;
      }
      await this.complete(
        file,
        bound?.versionId ?? null,
        bound?.etag ?? null,
        null,
        null,
      );
      return;
    }
    const evidence = bound?.versionId
      ? await this.storage.evidence(bound)
      : null;
    await this.complete(
      file,
      bound?.versionId ?? null,
      bound?.etag ?? null,
      evidence === 'CLEAN'
        ? 'COMPLETED/NO_THREATS_FOUND'
        : evidence === 'UNSAFE'
          ? 'RECOVERY_UNSAFE'
          : null,
      evidence,
    );
  }
  private async complete(
    file: ApplicationDocumentFile,
    ...input: [string | null, string | null, string | null, string | null]
  ) {
    await this.database.finalize(file.id, ...input);
    const [current] = await this.database.files(file.storageKey);
    if (!current || current.state === file.state) return;
    if (current.failureReason)
      this.logger.error({
        signal: current.failureReason,
        documentId: file.id,
      });
    else if (current.state === 'AVAILABLE')
      this.logger.log({
        signal: 'DOCUMENT_FINALIZED',
        documentId: file.id,
        processingMs: Date.now() - file.createdAt.getTime(),
      });
  }
}
