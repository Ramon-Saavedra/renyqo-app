import {
  Injectable,
  NotFoundException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import {
  ApplicationListingAccess,
  actorUserId as actorIdentity,
} from '../listings/application-listing-access';
import type { HumanAuthority } from '../provider-authorization/domain/authorization.types';
import { ApplicationDocumentState } from '../generated/prisma/enums';
import { ApplicationDocumentAccessService } from './application-document-access.service';
import { ApplicationDocumentConfigService } from './application-document-config.service';
import { ApplicationDocumentStorageService } from './application-document-storage.service';
import { ApplicationDocumentRequestService } from './application-document-request.service';
import { DocumentResponseDto } from './dto/document-response.dto';
import { documentUploadAllowed } from './application-document.policy';

@Injectable()
export class DocumentUploadService {
  constructor(
    private readonly listingBoundary: ApplicationListingAccess,
    private readonly access: ApplicationDocumentAccessService,
    private readonly config: ApplicationDocumentConfigService,
    private readonly storage: ApplicationDocumentStorageService,
    private readonly requests: ApplicationDocumentRequestService,
  ) {}
  async upload(
    applicationId: string,
    requestId: string,
    actor: HumanAuthority,
    input: Express.Multer.File,
  ): Promise<DocumentResponseDto> {
    const userId = actorIdentity(actor);
    const bucket = this.config.bucket;
    void this.config.account;
    void this.config.planArn;
    const file = await this.listingBoundary.mutate(
      actor,
      'applicant',
      applicationId,
      async (tx) => {
        await this.access.mutation(tx, applicationId, userId, 'applicant');
      },
      async (tx) => {
        await this.access.mutation(tx, applicationId, userId, 'applicant');
        const request = await tx.applicationDocumentRequest.findFirst({
          where: { id: requestId, applicationId, closedAt: null },
          include: { currentFile: true },
        });
        if (!request) throw new NotFoundException('Document request not found');
        if (!documentUploadAllowed(request.currentFile))
          throw new ConflictException('This request already has a document');
        const id = randomUUID();
        const now = Date.now();
        const attempt = await tx.applicationDocumentFile.create({
          data: {
            id,
            requestId,
            bucket,
            storageKey: `documents/${randomUUID()}/${id}`,
            checksum: createHash('sha256').update(input.buffer).digest('hex'),
            mimeType: input.mimetype,
            size: input.buffer.length,
            recoverAfter: new Date(now + this.config.recoveryDelayMs),
            expiresAt: new Date(now + this.config.processingTimeoutMs),
          },
        });
        await tx.applicationDocumentRequest.update({
          where: { id: requestId },
          data: { currentFileId: id },
        });
        return attempt;
      },
      'document.request',
    );
    let object: { versionId: string; etag: string };
    try {
      object = await this.storage.put(file, input.buffer);
    } catch {
      await this.listingBoundary.mutate(
        actor,
        'applicant',
        applicationId,
        async (tx) => {
          await this.access.mutation(tx, applicationId, userId, 'applicant');
        },
        (tx) =>
          tx.applicationDocumentFile.updateMany({
            where: { id: file.id, state: ApplicationDocumentState.PROCESSING },
            data: {
              state: ApplicationDocumentState.FAILED,
              failureReason: 'STORAGE_FAILED',
            },
          }),
        'document.request',
      );
      throw new ServiceUnavailableException('Document upload failed');
    }
    const saved = await this.listingBoundary.mutate(
      actor,
      'applicant',
      applicationId,
      async (tx) => {
        await this.access.mutation(tx, applicationId, userId, 'applicant');
      },
      async (tx) => {
        const current = await tx.applicationDocumentFile.findUniqueOrThrow({
          where: { id: file.id },
        });
        if (
          current.state === 'AVAILABLE' &&
          current.versionId === object.versionId &&
          current.etag === object.etag
        )
          return current; // Recovery may have completed while PUT was returning.
        if (current.state !== 'PROCESSING')
          throw new ConflictException('Upload attempt is no longer processing');
        if (
          current.versionId !== null &&
          (current.versionId !== object.versionId ||
            current.etag !== object.etag)
        )
          throw new ConflictException('Upload version is already bound');
        return tx.applicationDocumentFile.update({
          where: { id: file.id },
          data: { versionId: object.versionId, etag: object.etag },
        });
      },
      'document.request',
    );
    return this.requests.fileDto(saved);
  }
}
