import { Injectable, Logger } from '@nestjs/common';
import { DocumentWorkerDatabase } from './document-worker.database';
import { ApplicationDocumentFinalizationService } from '../application-document-finalization.service';

@Injectable()
export class DocumentRecoveryService {
  private readonly logger = new Logger(DocumentRecoveryService.name);
  constructor(
    private readonly database: DocumentWorkerDatabase,
    private readonly finalization: ApplicationDocumentFinalizationService,
  ) {}
  async run(): Promise<void> {
    const files = await this.database.files(null);
    for (const file of files) {
      try {
        await this.finalization.recover(file);
      } catch {
        this.logger.error({ signal: 'RECOVERY_FAILED', documentId: file.id });
        await this.database.defer(file.id);
      }
    }
    this.logger.log({ signal: 'WORKER_HEARTBEAT', inspected: files.length });
  }
}
