import {
  ApplicationListingAccess,
  actorUserId as actorIdentity,
  type ApplicationActor,
} from '../listings/application-listing-access';
import type { HumanAuthority } from '../provider-authorization/domain/authorization.types';
import {
  ConflictException,
  Injectable,
  NotFoundException,
  StreamableFile,
} from '@nestjs/common';
import {
  ApplicationDocumentState,
  ApplicationActivityType,
} from '../generated/prisma/enums';
import {
  ApplicationDocumentAccessService,
  type DocumentAudience,
} from './application-document-access.service';
import { DocumentUploadService } from './document-upload.service';
import { ApplicationDocumentRequestService } from './application-document-request.service';
import { ApplicationDocumentActivityService } from './application-document-activity.service';
import { DocumentResponseDto } from './dto/document-response.dto';
import {
  DocumentDownloadService,
  type DocumentHandoff,
} from './document-download.service';
import { documentUploadAllowed } from './application-document.policy';

@Injectable()
export class ApplicationDocumentService {
  constructor(
    private readonly downloads: DocumentDownloadService,
    private readonly uploads: DocumentUploadService,
    private readonly listingBoundary: ApplicationListingAccess,
    private readonly access: ApplicationDocumentAccessService,
    private readonly requests: ApplicationDocumentRequestService,
    private readonly activity: ApplicationDocumentActivityService,
  ) {}

  async authorizeUpload(
    applicationId: string,
    requestId: string,
    actor: HumanAuthority,
  ): Promise<void> {
    const userId = actorIdentity(actor);
    await this.listingBoundary.read(
      actor,
      'applicant',
      applicationId,
      async (tx) => {
        await this.access.authorize(tx, applicationId, userId, 'applicant');
      },
      async (tx) => {
        const application = await this.access.authorize(
          tx,
          applicationId,
          userId,
          'applicant',
        );
        if (!this.access.canMutate(application))
          throw new ConflictException(
            'Documents cannot be changed for this application',
          );
        const request = await tx.applicationDocumentRequest.findFirst({
          where: { id: requestId, applicationId, closedAt: null },
          include: { currentFile: true },
        });
        if (!request) throw new NotFoundException('Document request not found');
        if (!documentUploadAllowed(request.currentFile))
          throw new ConflictException('This request already has a document');
      },
      'document.read',
    );
  }

  upload(
    applicationId: string,
    requestId: string,
    actor: HumanAuthority,
    input: Express.Multer.File,
  ): Promise<DocumentResponseDto> {
    return this.uploads.upload(applicationId, requestId, actor, input);
  }
  async download(
    applicationId: string,
    documentId: string,
    actor: ApplicationActor,
    audience: DocumentAudience,
    handoff?: DocumentHandoff,
  ): Promise<StreamableFile> {
    return this.downloads.download(
      applicationId,
      documentId,
      actor,
      audience,
      handoff,
    );
  }

  review(
    applicationId: string,
    documentId: string,
    actor: ApplicationActor,
  ): Promise<DocumentResponseDto> {
    const userId = actorIdentity(actor);
    return this.listingBoundary.mutate(
      actor,
      'provider',
      applicationId,
      async (tx) => {
        await this.access.mutation(tx, applicationId, userId, 'provider');
      },
      async (tx) => {
        await this.access.mutation(tx, applicationId, userId, 'provider');
        const file = await tx.applicationDocumentFile.findFirst({
          where: {
            id: documentId,
            state: ApplicationDocumentState.AVAILABLE,
            request: {
              applicationId,
              closedAt: null,
              currentFileId: documentId,
            },
          },
          include: { request: true },
        });
        if (!file)
          throw new NotFoundException('Available current document not found');
        if (file.reviewedAt) return this.requests.fileDto(file);
        const reviewed = await tx.applicationDocumentFile.update({
          where: { id: documentId },
          data: { reviewedAt: new Date() },
        });
        await this.activity.append(
          tx,
          applicationId,
          file.requestId,
          file.request.type,
          ApplicationActivityType.DOCUMENT_REVIEWED,
        );
        return this.requests.fileDto(reviewed);
      },
      'document.review',
    );
  }
}
