import { ProviderAuthorizationModule } from '../provider-authorization/provider-authorization.module';
import { ListingConsumerAccessModule } from '../listings/listing-consumer-access.module';
import { VerificationSubjectService } from './verification-subject.service';
import { VerificationCommandReceiptService } from './verification-command-receipt.service';
import { VerificationRequirementService } from './verification-requirement.service';
import { VerificationDecisionService } from './verification-decision.service';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from '../prisma/prisma.module';
import { ApplicationDocumentAccessService } from './application-document-access.service';
import { ApplicationDocumentActivityService } from './application-document-activity.service';
import { ApplicationDocumentConfigService } from './application-document-config.service';
import { ApplicationDocumentStorageService } from './application-document-storage.service';

@Module({
  imports: [
    ProviderAuthorizationModule,
    ListingConsumerAccessModule,
    ConfigModule,
    PrismaModule,
  ],
  providers: [
    VerificationSubjectService,
    VerificationCommandReceiptService,
    VerificationRequirementService,
    VerificationDecisionService,
    ApplicationDocumentAccessService,
    ApplicationDocumentActivityService,
    ApplicationDocumentConfigService,
    ApplicationDocumentStorageService,
  ],
  exports: [
    VerificationSubjectService,
    VerificationCommandReceiptService,
    VerificationRequirementService,
    VerificationDecisionService,
    ApplicationDocumentAccessService,
    ApplicationDocumentActivityService,
    ApplicationDocumentConfigService,
    ApplicationDocumentStorageService,
  ],
})
export class ApplicationDocumentDomainModule {}
