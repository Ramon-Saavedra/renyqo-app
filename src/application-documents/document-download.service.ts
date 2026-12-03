import {
  Injectable,
  NotFoundException,
  type StreamableFile,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { types } from 'node:util';
import { auditFailure } from '../audit/observability/audit-failure';
import { AuditSignals } from '../audit/observability/audit-signals';
import {
  ApplicationListingAccess,
  actorUserId,
  type ApplicationActor,
} from '../listings/application-listing-access';
import {
  ApplicationDocumentAccessService,
  type DocumentAudience,
} from './application-document-access.service';
import { ApplicationDocumentStorageService } from './application-document-storage.service';

export type DocumentHandoff = (file: StreamableFile) => undefined;

@Injectable()
export class DocumentDownloadService {
  constructor(
    private readonly boundary: ApplicationListingAccess,
    private readonly access: ApplicationDocumentAccessService,
    private readonly storage: ApplicationDocumentStorageService,
  ) {}

  async download(
    applicationId: string,
    documentId: string,
    actor: ApplicationActor,
    audience: DocumentAudience,
    handoff?: DocumentHandoff,
  ): Promise<StreamableFile> {
    try {
      return await this.prepare(
        applicationId,
        documentId,
        actor,
        audience,
        handoff,
      );
    } catch (error) {
      if (error instanceof NotFoundException)
        throw new NotFoundException('Document not found');
      throw error;
    }
  }

  private async prepare(
    applicationId: string,
    documentId: string,
    actor: ApplicationActor,
    audience: DocumentAudience,
    handoff?: DocumentHandoff,
  ): Promise<StreamableFile> {
    if (handoff && types.isAsyncFunction(handoff))
      throw new TypeError('Document handoff must be synchronous');
    const authorize = async (
      tx: Parameters<ApplicationDocumentAccessService['authorize']>[0],
    ) => {
      await this.access.authorize(
        tx,
        applicationId,
        actorUserId(actor),
        audience,
      );
    };
    const file = await this.boundary.read(
      actor,
      audience,
      applicationId,
      authorize,
      async (tx) => {
        const file = await tx.applicationDocumentFile.findFirst({
          where: {
            id: documentId,
            request: { applicationId },
            state: 'AVAILABLE',
          },
        });
        if (!file?.versionId)
          throw new NotFoundException('Available document not found');
        return file;
      },
      'document.content.read',
    );
    const stream = await this.storage.download(file);
    const commandId = randomUUID();
    try {
      // Reauthorize the exact historical file after storage acquisition and
      // retain session/membership/resource locks until required Audit commits.
      await this.boundary.mutate(
        actor,
        audience,
        applicationId,
        authorize,
        async (tx, _listingId, context) => {
          const current = await tx.applicationDocumentFile.findFirst({
            where: {
              id: file.id,
              request: { applicationId },
              state: 'AVAILABLE',
              versionId: file.versionId,
              etag: file.etag,
            },
          });
          if (!current)
            throw new NotFoundException('Available document not found');
          const authority = 'authority' in actor ? actor.authority : actor;
          if (authority.mode !== 'SESSION_BOUND')
            throw new Error('Document session required');
          try {
            await tx.$executeRaw`SELECT audit_document_download_human(
            ${authority.userId}::uuid,${authority.authVersion},${authority.sessionId},
            ${context?.membershipId ?? null}::uuid,${context?.membershipRevision ?? null}::integer,
              ${applicationId}::uuid,${file.id}::uuid,${file.versionId},${commandId}::uuid)`;
          } catch (error) {
            new AuditSignals().report('AUDIT_APPEND_FAILED');
            throw auditFailure('Required download audit failed', error);
          }
        },
        'document.content.read',
      );
      // The committed authorization is the grant point. Enqueue transport in
      // this continuation, with no deferred controller/interceptor preparation.
      if (handoff) {
        const result: unknown = handoff(stream);
        if (result !== undefined) {
          if (types.isPromise(result)) void result.catch(() => undefined);
          throw new TypeError('Document handoff must return undefined');
        }
      }
      return stream;
    } catch (error) {
      stream.getStream().destroy();
      throw error;
    }
  }
}
