import {
  Injectable,
  Logger,
  ServiceUnavailableException,
  StreamableFile,
} from '@nestjs/common';
import {
  GetObjectCommand,
  GetObjectTaggingCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { Readable } from 'node:stream';
import { ApplicationDocumentConfigService } from './application-document-config.service';
import { workerDiagnostic } from './worker/worker-diagnostic';
import type { ApplicationDocumentFile } from '../generated/prisma/client';

@Injectable()
export class ApplicationDocumentStorageService {
  private readonly logger = new Logger(ApplicationDocumentStorageService.name);
  private readonly client: S3Client;
  constructor(private readonly config: ApplicationDocumentConfigService) {
    this.client = new S3Client({
      region: config.region,
      maxAttempts: 3,
      requestHandler: {
        connectionTimeout: 3000,
        requestTimeout: 15000,
        throwOnRequestTimeout: true,
      },
    });
  }

  onModuleDestroy(): void {
    this.client.destroy();
  }

  async put(
    file: ApplicationDocumentFile,
    buffer: Buffer,
  ): Promise<{ versionId: string; etag: string }> {
    const result = await this.client.send(
      new PutObjectCommand({
        Bucket: file.bucket,
        Key: file.storageKey,
        Body: buffer,
        ContentType: file.mimeType,
        ServerSideEncryption: 'AES256',
        IfNoneMatch: '*',
        ChecksumSHA256: Buffer.from(file.checksum, 'hex').toString('base64'),
        Metadata: { 'upload-attempt': file.id, sha256: file.checksum },
        ExpectedBucketOwner: this.config.account,
      }),
    );
    if (!result.VersionId || result.VersionId === 'null' || !result.ETag)
      throw new ServiceUnavailableException(
        'Document storage must be versioned',
      );
    return {
      versionId: result.VersionId,
      etag: result.ETag.replaceAll('"', ''),
    };
  }

  async evidence(
    file: ApplicationDocumentFile,
    abortSignal?: AbortSignal,
  ): Promise<'CLEAN' | 'PENDING' | 'UNSAFE'> {
    if (!file.versionId || file.bucket !== this.config.bucket) return 'UNSAFE';
    const input = {
      Bucket: file.bucket,
      Key: file.storageKey,
      VersionId: file.versionId,
      ExpectedBucketOwner: this.config.account,
    };
    const head = await this.client.send(new HeadObjectCommand(input), {
      abortSignal,
    });
    if (
      head.VersionId !== file.versionId ||
      head.Metadata?.['upload-attempt'] !== file.id ||
      head.Metadata?.sha256 !== file.checksum ||
      head.ContentLength !== file.size ||
      head.ContentType !== file.mimeType ||
      head.ETag?.replaceAll('"', '') !== file.etag
    )
      return 'UNSAFE';
    const tags = await this.client.send(new GetObjectTaggingCommand(input), {
      abortSignal,
    });
    const verdict = tags.TagSet?.find(
      (tag) => tag.Key === 'GuardDutyMalwareScanStatus',
    )?.Value;
    return verdict === 'NO_THREATS_FOUND'
      ? 'CLEAN'
      : verdict
        ? 'UNSAFE'
        : 'PENDING';
  }

  async recoverVersion(
    file: ApplicationDocumentFile,
  ): Promise<ApplicationDocumentFile | null> {
    if (file.bucket !== this.config.bucket) return null;
    const head = await this.client.send(
      new HeadObjectCommand({
        Bucket: file.bucket,
        Key: file.storageKey,
        ExpectedBucketOwner: this.config.account,
      }),
    );
    if (
      !head.VersionId ||
      head.VersionId === 'null' ||
      !head.ETag ||
      head.Metadata?.['upload-attempt'] !== file.id ||
      head.Metadata?.sha256 !== file.checksum ||
      head.ContentLength !== file.size ||
      head.ContentType !== file.mimeType
    )
      return null;
    return {
      ...file,
      versionId: head.VersionId,
      etag: head.ETag.replaceAll('"', ''),
    };
  }

  async download(file: ApplicationDocumentFile): Promise<StreamableFile> {
    try {
      return await this.prepareDownload(file);
    } catch (error) {
      if (error instanceof ServiceUnavailableException) throw error;
      this.logger.warn({
        signal: 'DOCUMENT_STORAGE_UNAVAILABLE',
        ...workerDiagnostic(error),
      });
      throw new ServiceUnavailableException(
        'Document storage is temporarily unavailable',
      );
    }
  }

  private async prepareDownload(
    file: ApplicationDocumentFile,
  ): Promise<StreamableFile> {
    if ((await this.evidence(file)) !== 'CLEAN')
      throw new ServiceUnavailableException('Document is not available');
    const result = await this.client.send(
      new GetObjectCommand({
        Bucket: file.bucket,
        Key: file.storageKey,
        VersionId: file.versionId ?? undefined,
        ExpectedBucketOwner: this.config.account,
      }),
    );
    if (!(result.Body instanceof Readable))
      throw new ServiceUnavailableException(
        'Document storage did not return a stream',
      );
    if (
      result.VersionId !== file.versionId ||
      result.ETag?.replaceAll('"', '') !== file.etag ||
      result.ContentLength !== file.size ||
      result.ContentType !== file.mimeType
    ) {
      result.Body.destroy();
      throw new ServiceUnavailableException(
        'Document storage version mismatch',
      );
    }
    const extension =
      file.mimeType === 'application/pdf'
        ? 'pdf'
        : file.mimeType === 'image/png'
          ? 'png'
          : 'jpg';
    return new StreamableFile(result.Body, {
      type: file.mimeType,
      length: file.size,
      disposition: `attachment; filename="document.${extension}"`,
    });
  }
}
