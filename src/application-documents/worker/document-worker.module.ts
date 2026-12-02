import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ApplicationDocumentConfigService } from '../application-document-config.service';
import { ApplicationDocumentStorageService } from '../application-document-storage.service';
import { ApplicationDocumentFinalizationService } from '../application-document-finalization.service';
import { DocumentWorkerDatabase } from './document-worker.database';
import { DocumentQueueService } from './document-queue.service';
import { DocumentRecoveryService } from './document-recovery.service';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: (env: Record<string, unknown>) => {
        new ApplicationDocumentConfigService(
          new ConfigService(env),
        ).validateWorker();
        return env;
      },
    }),
  ],
  providers: [
    DocumentQueueService,
    DocumentRecoveryService,
    DocumentWorkerDatabase,
    ApplicationDocumentConfigService,
    ApplicationDocumentStorageService,
    ApplicationDocumentFinalizationService,
  ],
})
export class DocumentWorkerModule {}
