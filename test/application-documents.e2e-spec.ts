import { DocumentWorkerFixture } from './document-worker.fixture';
import { expectDocumentEvidencePreserved } from './document-requirement-fixture';
import { WorkspaceFixture } from './provider-workspaces.fixture';
import { prismaServiceWithSharedPool } from './e2e-prisma-override';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Server } from 'node:https';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { installE2eSessionMiddleware } from './e2e-session-middleware';
import { expectSessionAuthSetCookie } from './e2e-session-cookie-expectations';
import {
  blockedApplicantRouteStatus,
  wrongAudienceStatus,
} from './e2e-wrong-audience';
import request, { type Response } from 'supertest';
import { jest } from '@jest/globals';
import { AppModule } from '../src/app.module';
import { ApplicationDocumentStorageService } from '../src/application-documents/application-document-storage.service';
import { ApplicationDocumentFinalizationService } from '../src/application-documents/application-document-finalization.service';
import { ApplicationDocumentService } from '../src/application-documents/application-document.service';
import { ApplicationDocumentRequestService } from '../src/application-documents/application-document-request.service';
import { DocumentRecoveryService } from '../src/application-documents/worker/document-recovery.service';
import {
  ApplicationDocumentState,
  ApplicationDocumentType,
} from '../src/generated/prisma/enums';
import { StreamableFile } from '@nestjs/common';
import type { ApplicationDocumentFile } from '../src/generated/prisma/client';
import type { DocumentScanVerdict } from '../src/application-documents/application-document-finalization.service';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  ApplicationStatus,
  ApplicationActivityType,
  ListingStatus,
} from '../src/generated/prisma/enums';
import { assertSafeE2EDatabaseUrl } from './e2e-database-safety';
import {
  createPublishedListingForProvider,
  republishListingAfterRentForProvider,
  updateListingForProvider,
} from './e2e-workspace-listing';
import {
  bindProviderWorkspaceHeader,
  providerActorFor,
} from './e2e-provider-context';
import type { ProviderActor } from '../src/provider-authorization/provider-listing-access';

type RequestTarget = Parameters<typeof request>[0];
type Agent = ReturnType<typeof request.agent>;

function body(response: Response): Record<string, unknown> {
  const value: unknown = response.body;
  if (!isRecord(value)) {
    throw new Error('Expected an object response');
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== 'string') throw new Error(`Expected string ${key}`);
  return value;
}

describe('Application documents E2E', () => {
  const database = new WorkspaceFixture();
  let app: INestApplication;
  let prisma: PrismaService;
  let worker: DocumentWorkerFixture;
  let finalizer: ApplicationDocumentFinalizationService;
  let server: RequestTarget;
  let certificate: Buffer;
  let tlsDirectory: string | undefined;
  let provider: { agent: Agent; id: string };
  let applicant: { agent: Agent; id: string };
  let applicationId: string;
  let listingId: string;
  let providerActor: ProviderActor;

  function path(
    side: 'provider' | 'applicant',
    suffix = '/document-requests',
  ): string {
    return `/api/v1/${side}/applications/${applicationId}${suffix}`;
  }

  async function register(role: 'applicant' | 'provider') {
    const agent = request.agent(server).ca(certificate);
    const response = await agent
      .post('/api/v1/auth/register')
      .send({
        name: `Conversation ${role}`,
        email: `${randomUUID()}@e2e.renyqo.test`,
        password: 'StrongPass123',
        role,
        acceptedTerms: true,
        acceptedPrivacy: true,
        ...(role === 'provider' ? { providerType: 'private' } : {}),
      })
      .expect(201);
    expectSessionAuthSetCookie(response.headers['set-cookie']);
    const id = getString(body(response), 'id');
    if (role === 'provider') {
      await bindProviderWorkspaceHeader(prisma, id, agent);
    }
    return { agent, id };
  }

  beforeAll(async () => {
    // One disposable schema for this suite, replaying the complete migrations.
    await database.start(null);
  });

  beforeAll(async () => {
    const url = process.env['E2E_DATABASE_URL'];
    if (!url || process.env['E2E_DATABASE_ALLOW_RESET'] !== 'true') {
      throw new Error('Dedicated E2E database and reset marker required');
    }
    assertSafeE2EDatabaseUrl(url);
    process.env['DATABASE_URL'] = url;
    process.env['NODE_ENV'] = 'test';
    process.env['SESSION_SECRET'] =
      'e2e-session-secret-at-least-thirty-two-characters';
    process.env['FRONTEND_URL'] = 'http://localhost:3001';
    process.env['DOCUMENTS_S3_BUCKET'] = 'renyqo-documents-e2e';
    process.env['DOCUMENTS_AWS_ACCOUNT_ID'] = '111122223333';
    process.env['DOCUMENTS_GUARDDUTY_PLAN_ARN'] =
      'arn:aws:guardduty:eu-central-1:111122223333:malware-protection-plan/e2e';
    const module = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PrismaService)
      .useValue(
        prismaServiceWithSharedPool(
          database.prisma,
          database.pool,
          database.schema,
        ),
      )
      .compile();
    tlsDirectory = mkdtempSync(join(tmpdir(), 'renyqo-conversation-tls-'));
    const keyPath = join(tlsDirectory, 'key.pem');
    const certPath = join(tlsDirectory, 'cert.pem');
    const openssl =
      process.platform === 'win32'
        ? join(
            process.env['ProgramFiles'] ?? 'C:\\Program Files',
            'Git',
            'usr',
            'bin',
            'openssl.exe',
          )
        : 'openssl';
    execFileSync(
      openssl,
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-sha256',
        '-noenc',
        '-keyout',
        keyPath,
        '-out',
        certPath,
        '-days',
        '1',
        '-subj',
        '/CN=localhost',
        '-addext',
        'subjectAltName=DNS:localhost,IP:127.0.0.1',
      ],
      { stdio: 'ignore', timeout: 10000 },
    );
    certificate = readFileSync(certPath);
    app = module.createNestApplication({
      httpsOptions: { key: readFileSync(keyPath), cert: certificate },
    });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    installE2eSessionMiddleware(app);
    prisma = app.get(PrismaService);
    await app.init();
    const workerUrl = new URL(process.env['E2E_DATABASE_URL']!);
    workerUrl.searchParams.set('schema', database.schema);
    worker = new DocumentWorkerFixture({
      applicationUrl: workerUrl.href,
      admin: database.pool,
    });
    await worker.start();
    finalizer = new ApplicationDocumentFinalizationService(
      worker.database,
      app.get(ApplicationDocumentStorageService),
    );
    const target: unknown = app.getHttpServer();
    if (!(target instanceof Server)) throw new Error('Missing HTTP server');
    server = target;
  });

  beforeEach(async () => {
    provider = await register('provider');
    applicant = await register('applicant');
    providerActor = await providerActorFor(prisma, provider.id);
    const listing = await createPublishedListingForProvider(
      prisma,
      provider.id,
      {
        displayOrder: 1,
        title: 'Conversation listing',
      },
    );
    listingId = listing.id;
    const application = await prisma.application.create({
      data: {
        listingId,
        applicantId: applicant.id,
        status: ApplicationStatus.ACTIVE,
        activeAt: new Date(),
      },
    });
    applicationId = application.id;
  });

  afterEach(() => {
    // Every test owns fresh users/listing/application; retain evidence until the
    // suite ends instead of racing an uncancelled global TRUNCATE between tests.
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await worker?.stop();
    try {
      if (app) await app.close();
    } finally {
      await database.stop();
      if (tlsDirectory) rmSync(tlsDirectory, { recursive: true, force: true });
    }
  });

  const pdf = Buffer.from(
    '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF',
  );

  async function createRequest(
    type: ApplicationDocumentType = ApplicationDocumentType.SCHUFA,
  ) {
    const result = await provider.agent
      .post(path('provider'))
      .send({ requests: [{ type }] })
      .expect(201);
    const data: unknown = result.body;
    if (!Array.isArray(data) || !isRecord(data[0]))
      throw new Error('Expected request list');
    return getString(data[0], 'id');
  }

  async function upload(requestId: string) {
    jest
      .spyOn(app.get(ApplicationDocumentStorageService), 'put')
      .mockImplementation((file) =>
        Promise.resolve({ versionId: `version-${file.id}`, etag: 'e2e-etag' }),
      );
    jest
      .spyOn(app.get(ApplicationDocumentStorageService), 'evidence')
      .mockResolvedValue('CLEAN');
    const response = await applicant.agent
      .post(path('applicant', `/document-requests/${requestId}/document`))
      .attach('file', pdf, {
        filename: 'private-identity.pdf',
        contentType: 'application/pdf',
      })
      .expect(201);
    const file = await prisma.applicationDocumentFile.findUniqueOrThrow({
      where: { id: getString(body(response), 'id') },
    });
    return file;
  }

  function verdict(
    file: ApplicationDocumentFile,
    clean = true,
  ): DocumentScanVerdict {
    return {
      bucket: file.bucket,
      key: file.storageKey,
      versionId: file.versionId ?? '',
      etag: file.etag ?? '',
      occurredAt: new Date(),
      verdict: clean ? 'COMPLETED/NO_THREATS_FOUND' : 'COMPLETED/THREATS_FOUND',
      clean,
    };
  }

  async function finalize(file: ApplicationDocumentFile) {
    await finalizer.process(verdict(file));
  }

  it('creates safe requests, distinguishes OTHER labels, and rejects normalized duplicates atomically', async () => {
    const response = await provider.agent
      .post(path('provider'))
      .send({
        requests: [
          { type: 'SCHUFA' },
          { type: 'OTHER', customLabel: '  Arbeitsvertrag  ' },
          { type: 'OTHER', customLabel: 'Mietschuldenfreiheitsbescheinigung' },
        ],
      })
      .expect(201);
    expect(response.body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'OTHER',
          customLabel: 'Arbeitsvertrag',
          status: 'UPLOAD_REQUIRED',
          canUpload: false,
          canCancel: true,
          canRequestReplacement: false,
        }),
      ]),
    );
    const createdList = await provider.agent.get(path('provider')).expect(200);
    expect(createdList.body).toEqual(response.body);
    await provider.agent
      .post(path('provider'))
      .send({
        requests: [
          { type: 'INCOME_PROOF' },
          { type: 'OTHER', customLabel: 'ARBEITSVERTRAG' },
        ],
      })
      .expect(409);
    expect(
      await prisma.applicationDocumentRequest.count({
        where: { applicationId },
      }),
    ).toBe(3);
    expect(
      await prisma.applicationActivity.count({
        where: {
          applicationId,
          type: ApplicationActivityType.DOCUMENT_REQUESTED,
        },
      }),
    ).toBe(3);
    expect(JSON.stringify(response.body)).not.toMatch(
      /providerId|applicantId|storageKey|bucket|passwordHash|income|versionId|checksum/,
    );
  });

  it('supports maximum-length Unicode labels whose case normalization expands', async () => {
    const customLabel = 'İ'.repeat(100);
    await provider.agent
      .post(path('provider'))
      .send({ requests: [{ type: 'OTHER', customLabel }] })
      .expect(201);
    await provider.agent
      .post(path('provider'))
      .send({ requests: [{ type: 'OTHER', customLabel }] })
      .expect(409);
    expect(
      await prisma.applicationDocumentRequest.count({
        where: { applicationId },
      }),
    ).toBe(1);
  });

  it.each([
    { type: 'OTHER' },
    { type: 'OTHER', customLabel: '<script>' },
    { type: 'SCHUFA', customLabel: 'invalid' },
    { type: 'UNKNOWN' },
    { type: 'OTHER', customLabel: '\t' },
  ])('rejects invalid request input %j', async (input) => {
    await provider.agent
      .post(path('provider'))
      .send({ requests: [input] })
      .expect(400);
    expect(
      await prisma.applicationDocumentRequest.count({
        where: { applicationId },
      }),
    ).toBe(0);
  });

  it('enforces roles, ownership, cross-application scope and WAITING anonymity before upload', async () => {
    const requestId = await createRequest();
    await request(server).get(path('provider')).ca(certificate).expect(401);
    await applicant.agent
      .post(path('provider'))
      .send({ requests: [{ type: 'SCHUFA' }] })
      .expect(wrongAudienceStatus);
    await provider.agent
      .post(path('applicant', `/document-requests/${requestId}/document`))
      .attach('file', pdf, {
        filename: 'document.pdf',
        contentType: 'application/pdf',
      })
      .expect(blockedApplicantRouteStatus);
    const otherProvider = await register('provider');
    const otherApplicant = await register('applicant');
    await otherProvider.agent.get(path('provider')).expect(404);
    await otherApplicant.agent.get(path('applicant')).expect(404);
    await otherApplicant.agent
      .post(path('applicant', `/document-requests/${requestId}/document`))
      .attach('file', pdf, {
        filename: 'document.pdf',
        contentType: 'application/pdf',
      })
      .expect(404);
    await applicant.agent
      .post(path('applicant', `/document-requests/${randomUUID()}/document`))
      .attach('file', pdf, {
        filename: 'document.pdf',
        contentType: 'application/pdf',
      })
      .expect(404);
    await prisma.application.update({
      where: { id: applicationId },
      data: { status: ApplicationStatus.WAITING },
    });
    await provider.agent.get(path('provider')).expect(404);
    await provider.agent
      .post(path('provider'))
      .send({ requests: [{ type: 'INCOME_PROOF' }] })
      .expect(404);
    await provider.agent
      .get(`/api/v1/provider/applications/${applicationId}/activity`)
      .expect(404);
    await applicant.agent
      .post(path('applicant', `/document-requests/${requestId}/document`))
      .attach('file', pdf, {
        filename: 'document.pdf',
        contentType: 'application/pdf',
      })
      .expect(409);
    const result = await applicant.agent.get(path('applicant')).expect(200);
    expect(result.body).toEqual([
      expect.objectContaining({ canUpload: false }),
    ]);
  });

  it('rejects real cross-application IDs even when both applications have the same owners', async () => {
    const primaryRequest = await createRequest();
    const secondListing = await createPublishedListingForProvider(
      prisma,
      provider.id,
      { displayOrder: 2 },
    );
    const secondApplication = await prisma.application.create({
      data: {
        listingId: secondListing.id,
        applicantId: applicant.id,
        status: ApplicationStatus.ACTIVE,
        activeAt: new Date(),
      },
    });
    const [secondRequest] = await app
      .get(ApplicationDocumentRequestService)
      .create(secondApplication.id, providerActor, [
        { type: ApplicationDocumentType.SCHUFA },
      ]);
    const storage = app.get(ApplicationDocumentStorageService);
    const put = jest
      .spyOn(storage, 'put')
      .mockImplementation((file) =>
        Promise.resolve({ versionId: `version-${file.id}`, etag: 'e2e-etag' }),
      );
    const crossUpload = path(
      'applicant',
      `/document-requests/${secondRequest.id}/document`,
    );
    await applicant.agent
      .post(crossUpload)
      .attach('file', pdf, {
        filename: 'document.pdf',
        contentType: 'application/pdf',
      })
      .expect(404);
    expect(put).not.toHaveBeenCalled();
    const received = await applicant.agent
      .post(
        `/api/v1/applicant/applications/${secondApplication.id}/document-requests/${secondRequest.id}/document`,
      )
      .attach('file', pdf, {
        filename: 'document.pdf',
        contentType: 'application/pdf',
      })
      .expect(201);
    const file = await prisma.applicationDocumentFile.findUniqueOrThrow({
      where: { id: getString(body(received), 'id') },
    });
    jest.spyOn(storage, 'evidence').mockResolvedValue('CLEAN');
    await finalize(file);
    const download = jest
      .spyOn(storage, 'download')
      .mockImplementation(() => Promise.resolve(new StreamableFile(pdf)));
    const affectedApplications = [applicationId, secondApplication.id];
    const beforeRequests = await prisma.applicationDocumentRequest.findMany({
      where: { applicationId: { in: affectedApplications } },
      orderBy: { id: 'asc' },
    });
    const beforeFiles = await prisma.applicationDocumentFile.findMany({
      where: { request: { applicationId: { in: affectedApplications } } },
      orderBy: { id: 'asc' },
    });
    const beforeActivities = await prisma.applicationActivity.findMany({
      where: { applicationId: { in: affectedApplications } },
      orderBy: { id: 'asc' },
    });
    await provider.agent
      .get(path('provider', `/documents/${file.id}/content`))
      .expect(404);
    await applicant.agent
      .get(path('applicant', `/documents/${file.id}/content`))
      .expect(404);
    expect(download).not.toHaveBeenCalled();
    await provider.agent
      .post(path('provider', `/documents/${file.id}/review`))
      .send({ status: 'REVIEWED' })
      .expect(404);
    await provider.agent
      .post(
        path('provider', `/document-requests/${secondRequest.id}/replacements`),
      )
      .send({})
      .expect(404);
    await applicant.agent
      .post(
        `/api/v1/applicant/applications/${secondApplication.id}/document-requests/${primaryRequest}/document`,
      )
      .attach('file', pdf, {
        filename: 'document.pdf',
        contentType: 'application/pdf',
      })
      .expect(404);
    expect(put).toHaveBeenCalledTimes(1);
    expect(
      await prisma.applicationDocumentRequest.findMany({
        where: { applicationId: { in: affectedApplications } },
        orderBy: { id: 'asc' },
      }),
    ).toEqual(beforeRequests);
    expect(
      await prisma.applicationDocumentFile.findMany({
        where: { request: { applicationId: { in: affectedApplications } } },
        orderBy: { id: 'asc' },
      }),
    ).toEqual(beforeFiles);
    expect(
      await prisma.applicationActivity.findMany({
        where: { applicationId: { in: affectedApplications } },
        orderBy: { id: 'asc' },
      }),
    ).toEqual(beforeActivities);
    await provider.agent
      .get(
        `/api/v1/provider/applications/${secondApplication.id}/documents/${file.id}/content`,
      )
      .expect(200);
  });

  it('rejects empty, mismatched, oversized, additional and unrequested files', async () => {
    const requestId = await createRequest();
    const endpoint = path(
      'applicant',
      `/document-requests/${requestId}/document`,
    );
    await applicant.agent
      .post(endpoint)
      .attach('file', Buffer.alloc(0), {
        filename: 'empty.pdf',
        contentType: 'application/pdf',
      })
      .expect(400);
    await applicant.agent
      .post(endpoint)
      .attach('file', Buffer.from('not a PDF'), {
        filename: 'fake.pdf',
        contentType: 'application/pdf',
      })
      .expect(400);
    await applicant.agent
      .post(endpoint)
      .attach('file', pdf, { filename: 'fake.png', contentType: 'image/png' })
      .expect(400);
    await applicant.agent
      .post(endpoint)
      .attach('file', Buffer.alloc(10 * 1024 * 1024 + 1), {
        filename: 'large.pdf',
        contentType: 'application/pdf',
      })
      .expect(413);
    await applicant.agent
      .post(endpoint)
      .attach('file', pdf, {
        filename: 'document.pdf',
        contentType: 'application/pdf',
      })
      .attach('file', pdf, {
        filename: 'document.pdf',
        contentType: 'application/pdf',
      })
      .expect(400);
    await applicant.agent
      .post(endpoint)
      .field('type', 'SCHUFA')
      .attach('file', pdf, {
        filename: 'document.pdf',
        contentType: 'application/pdf',
      })
      .expect(400);
    expect(
      await prisma.applicationDocumentFile.count({
        where: { request: { applicationId } },
      }),
    ).toBe(0);
  });

  it('keeps uploads PROCESSING and inaccessible until clean finalization, with no filename in activity', async () => {
    const requestId = await createRequest();
    const file = await upload(requestId);
    expect(file.state).toBe(ApplicationDocumentState.PROCESSING);
    expect(
      await prisma.applicationActivity.count({
        where: {
          applicationId,
          type: ApplicationActivityType.DOCUMENT_UPLOADED,
        },
      }),
    ).toBe(0);
    await provider.agent
      .get(path('provider', `/documents/${file.id}/content`))
      .expect(404);
    await finalize(file);
    const activity = await prisma.applicationActivity.findFirstOrThrow({
      where: { applicationId, type: ApplicationActivityType.DOCUMENT_UPLOADED },
    });
    expect(activity.payload).toEqual({ requestId, documentType: 'SCHUFA' });
    expect(activity.actorUserId).toBeNull();
    expect(JSON.stringify(activity)).not.toContain('private-identity');
    jest
      .spyOn(app.get(ApplicationDocumentStorageService), 'download')
      .mockImplementation(() => Promise.resolve(new StreamableFile(pdf)));
    const response = await provider.agent
      .get(path('provider', `/documents/${file.id}/content`))
      .expect(200);
    expect(response.headers['cache-control']).toBe('private, no-store');
    await applicant.agent
      .get(path('applicant', `/documents/${file.id}/content`))
      .expect(200);
    const other = await register('provider');
    await other.agent
      .get(path('provider', `/documents/${file.id}/content`))
      .expect(404);
    await other.agent
      .post(path('provider', `/documents/${file.id}/review`))
      .send({ status: 'REVIEWED' })
      .expect(404);
    await provider.agent
      .post(path('provider', `/documents/${file.id}/review`))
      .send({ status: 'REVIEWED' })
      .expect(201);
    await provider.agent
      .post(path('provider', `/documents/${file.id}/review`))
      .send({ status: 'REVIEWED' })
      .expect(201);
    expect(
      await prisma.applicationActivity.count({
        where: {
          applicationId,
          type: ApplicationActivityType.DOCUMENT_REVIEWED,
        },
      }),
    ).toBe(1);
  });

  it('serializes competing uploads and idempotently finalizes concurrent duplicate deliveries', async () => {
    const requestId = await createRequest();
    jest
      .spyOn(app.get(ApplicationDocumentStorageService), 'put')
      .mockImplementation((file) =>
        Promise.resolve({ versionId: `version-${file.id}`, etag: 'e2e-etag' }),
      );
    const endpoint = path(
      'applicant',
      `/document-requests/${requestId}/document`,
    );
    const uploads = await Promise.all([
      applicant.agent.post(endpoint).attach('file', pdf, {
        filename: 'document.pdf',
        contentType: 'application/pdf',
      }),
      applicant.agent.post(endpoint).attach('file', pdf, {
        filename: 'document.pdf',
        contentType: 'application/pdf',
      }),
    ]);
    expect(uploads.map((response) => response.status).sort()).toEqual([
      201, 409,
    ]);
    const file = await prisma.applicationDocumentFile.findFirstOrThrow({
      where: { request: { applicationId } },
    });
    jest
      .spyOn(app.get(ApplicationDocumentStorageService), 'evidence')
      .mockResolvedValue('CLEAN');
    await Promise.all([finalize(file), finalize(file), finalize(file)]);
    expect(
      await prisma.applicationDocumentFile.count({
        where: { request: { applicationId } },
      }),
    ).toBe(1);
    expect(
      await prisma.applicationActivity.count({
        where: {
          applicationId,
          type: ApplicationActivityType.DOCUMENT_UPLOADED,
        },
      }),
    ).toBe(1);
  });

  it('serializes duplicate predefined requests and competing replacement rounds', async () => {
    const requests = app.get(ApplicationDocumentRequestService);
    const input = [{ type: ApplicationDocumentType.SCHUFA }];
    const results = await Promise.allSettled([
      requests.create(applicationId, providerActor, input),
      requests.create(applicationId, providerActor, input),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ]);
    const first = await prisma.applicationDocumentRequest.findFirstOrThrow({
      where: { applicationId },
    });
    const file = await upload(first.id);
    await finalize(file);
    const replacements = await Promise.allSettled([
      requests.replace(applicationId, first.id, providerActor),
      requests.replace(applicationId, first.id, providerActor),
    ]);
    expect(replacements.map((result) => result.status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ]);
    expect(
      await prisma.applicationDocumentRequest.count({
        where: { applicationId },
      }),
    ).toBe(2);
  });

  it('rejects replacement before a received document exists', async () => {
    const requestId = await createRequest();
    const list = await provider.agent.get(path('provider')).expect(200);
    expect(list.body).toEqual([
      expect.objectContaining({
        id: requestId,
        status: 'UPLOAD_REQUIRED',
        canRequestReplacement: false,
      }),
    ]);
    await provider.agent
      .post(path('provider', `/document-requests/${requestId}/replacements`))
      .send({})
      .expect(409);
  });

  it('preserves reviewed history and immutable storage keys when creating a replacement', async () => {
    const requestId = await createRequest();
    const first = await upload(requestId);
    await finalize(first);
    await app
      .get(ApplicationDocumentService)
      .review(applicationId, first.id, providerActor);
    const result = await provider.agent
      .post(path('provider', `/document-requests/${requestId}/replacements`))
      .send({})
      .expect(201);
    expect(result.body).toEqual(
      expect.objectContaining({
        canUpload: false,
        canRequestReplacement: false,
      }),
    );
    const replacementList = await provider.agent
      .get(path('provider'))
      .expect(200);
    expect(replacementList.body).toEqual(expect.arrayContaining([result.body]));
    const second = await upload(getString(body(result), 'id'));
    expect(second.storageKey).not.toBe(first.storageKey);
    expect(second.requestId).not.toBe(first.requestId);
    const previous = await prisma.applicationDocumentFile.findUniqueOrThrow({
      where: { id: first.id },
    });
    expect(previous.availableAt).not.toBeNull();
    expect(previous.reviewedAt).not.toBeNull();
    const list = await provider.agent.get(path('provider')).expect(200);
    expect(list.body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: requestId, status: 'SUPERSEDED' }),
        expect.objectContaining({ round: 2, status: 'PROCESSING' }),
      ]),
    );
  });

  it('ignores stale versions and old attempts without changing the current replacement', async () => {
    const requestId = await createRequest();
    const first = await upload(requestId);
    await finalize(first);
    const replacement = await app
      .get(ApplicationDocumentRequestService)
      .replace(applicationId, requestId, providerActor);
    const second = await upload(replacement.id);
    await finalizer.process({ ...verdict(first), versionId: 'wrong-version' });
    expect(
      (
        await prisma.applicationDocumentFile.findUniqueOrThrow({
          where: { id: first.id },
        })
      ).state,
    ).toBe('AVAILABLE');
    expect(
      (
        await prisma.applicationDocumentFile.findUniqueOrThrow({
          where: { id: second.id },
        })
      ).state,
    ).toBe('PROCESSING');
    expect(
      await prisma.applicationActivity.count({
        where: {
          applicationId,
          type: ApplicationActivityType.DOCUMENT_UPLOADED,
        },
      }),
    ).toBe(1);
  });

  it.each([
    'COMPLETED/THREATS_FOUND',
    'FAILED/FAILED',
    'SKIPPED/UNSUPPORTED',
    'SKIPPED/ACCESS_DENIED',
    'TAGGING_FAILED',
  ])(
    'never publishes %s or allows a late clean verdict to revive it',
    async (result) => {
      const file = await upload(await createRequest());
      await finalizer.process({ ...verdict(file, false), verdict: result });
      await finalize(file);
      expect(
        (
          await prisma.applicationDocumentFile.findUniqueOrThrow({
            where: { id: file.id },
          })
        ).state,
      ).toBe('FAILED');
      expect(
        await prisma.applicationActivity.count({
          where: {
            applicationId,
            type: ApplicationActivityType.DOCUMENT_UPLOADED,
          },
        }),
      ).toBe(0);
      await applicant.agent
        .get(path('applicant', `/documents/${file.id}/content`))
        .expect(404);
    },
  );

  it('revokes a previously available document when a contradictory verdict arrives', async () => {
    const requestId = await createRequest();
    const file = await upload(requestId);
    await finalize(file);
    await finalizer.process(verdict(file, false));
    const failed = await prisma.applicationDocumentFile.findUniqueOrThrow({
      where: { id: file.id },
    });
    expect(failed.state).toBe('FAILED');
    expect(failed.failureReason).toBe('CONTRADICTORY_VERDICT');
    const requests = await applicant.agent
      .get(path('applicant', '/document-requests'))
      .expect(200);
    const responseRows: unknown = requests.body;
    expect(responseRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: requestId, canUpload: false }),
      ]),
    );
    await applicant.agent
      .post(path('applicant', `/document-requests/${requestId}/document`))
      .attach('file', pdf, {
        filename: 'retry.pdf',
        contentType: 'application/pdf',
      })
      .expect(409);
    expect(
      await prisma.applicationDocumentFile.count({ where: { requestId } }),
    ).toBe(1);
    await provider.agent
      .get(path('provider', `/documents/${file.id}/content`))
      .expect(404);
    await finalize(file);
    expect(
      (
        await prisma.applicationDocumentFile.findUniqueOrThrow({
          where: { id: file.id },
        })
      ).state,
    ).toBe('FAILED');
  });

  it('refuses finalization on an ETag mismatch or unsafe storage evidence', async () => {
    const first = await upload(await createRequest());
    await finalizer.process({ ...verdict(first), etag: 'different' });
    expect(
      (
        await prisma.applicationDocumentFile.findUniqueOrThrow({
          where: { id: first.id },
        })
      ).state,
    ).toBe('FAILED');
    const second = await upload(
      await createRequest(ApplicationDocumentType.INCOME_PROOF),
    );
    jest
      .spyOn(app.get(ApplicationDocumentStorageService), 'evidence')
      .mockResolvedValue('UNSAFE');
    await finalize(second);
    expect(
      (
        await prisma.applicationDocumentFile.findUniqueOrThrow({
          where: { id: second.id },
        })
      ).state,
    ).toBe('FAILED');
  });

  it('retries missing tags and event-before-version races, then safely finalizes', async () => {
    const file = await upload(await createRequest());
    await prisma.applicationDocumentFile.update({
      where: { id: file.id },
      data: { versionId: null },
    });
    await expect(finalize(file)).rejects.toThrow('version');
    await prisma.applicationDocumentFile.update({
      where: { id: file.id },
      data: { versionId: file.versionId },
    });
    jest
      .spyOn(app.get(ApplicationDocumentStorageService), 'evidence')
      .mockResolvedValue('PENDING');
    await expect(finalize(file)).rejects.toThrow('tag');
    expect(
      (
        await prisma.applicationDocumentFile.findUniqueOrThrow({
          where: { id: file.id },
        })
      ).state,
    ).toBe('PROCESSING');
    jest
      .spyOn(app.get(ApplicationDocumentStorageService), 'evidence')
      .mockResolvedValue('CLEAN');
    await finalize(file);
    expect(
      (
        await prisma.applicationDocumentFile.findUniqueOrThrow({
          where: { id: file.id },
        })
      ).state,
    ).toBe('AVAILABLE');
  });

  it('recovers only overdue attempts and makes hard timeouts permanently inaccessible', async () => {
    const first = await upload(await createRequest());
    const second = await upload(
      await createRequest(ApplicationDocumentType.INCOME_PROOF),
    );
    await prisma.applicationDocumentFile.update({
      where: { id: first.id },
      data: { recoverAfter: new Date(0) },
    });
    const recovery = new DocumentRecoveryService(worker.database, finalizer);
    await recovery.run();
    expect(
      (
        await prisma.applicationDocumentFile.findUniqueOrThrow({
          where: { id: first.id },
        })
      ).state,
    ).toBe('AVAILABLE');
    expect(
      (
        await prisma.applicationDocumentFile.findUniqueOrThrow({
          where: { id: second.id },
        })
      ).state,
    ).toBe('PROCESSING');
    await prisma.applicationDocumentFile.update({
      where: { id: second.id },
      data: { recoverAfter: new Date(0), expiresAt: new Date(0) },
    });
    await recovery.run();
    await finalize(second);
    expect(
      (
        await prisma.applicationDocumentFile.findUniqueOrThrow({
          where: { id: second.id },
        })
      ).failureReason,
    ).toBe('PROCESSING_TIMEOUT');
  });

  it.each([
    ApplicationStatus.REJECTED,
    ApplicationStatus.WITHDRAWN,
    ApplicationStatus.ACCEPTED,
  ])(
    'retains authorized history while %s disables mutations',
    async (status) => {
      const requestId = await createRequest();
      const file = await upload(requestId);
      await finalize(file);
      await prisma.application.update({
        where: { id: applicationId },
        data: { status },
      });
      await provider.agent.get(path('provider')).expect(200);
      await applicant.agent.get(path('applicant')).expect(200);
      jest
        .spyOn(app.get(ApplicationDocumentStorageService), 'download')
        .mockImplementation(() => Promise.resolve(new StreamableFile(pdf)));
      await provider.agent
        .get(path('provider', `/documents/${file.id}/content`))
        .expect(200);
      await provider.agent
        .post(path('provider'))
        .send({ requests: [{ type: 'INCOME_PROOF' }] })
        .expect(409);
      await provider.agent
        .post(path('provider', `/document-requests/${requestId}/replacements`))
        .send({})
        .expect(409);
      await provider.agent
        .post(path('provider', `/documents/${file.id}/review`))
        .send({ status: 'REVIEWED' })
        .expect(409);
    },
  );

  it('blocks RENTED mutations and pending finalization, then resumes outstanding requests on ACTIVE restoration', async () => {
    const requestId = await createRequest();
    const file = await upload(requestId);
    await updateListingForProvider(prisma, listingId, {
      status: ListingStatus.RENTED,
    });
    await finalize(file);
    expect(
      (
        await prisma.applicationDocumentFile.findUniqueOrThrow({
          where: { id: file.id },
        })
      ).state,
    ).toBe('FAILED');
    await provider.agent
      .post(path('provider'))
      .send({ requests: [{ type: 'INCOME_PROOF' }] })
      .expect(409);
    await prisma.application.update({
      where: { id: applicationId },
      data: { status: ApplicationStatus.REJECTED },
    });
    await applicant.agent
      .post(path('applicant', `/document-requests/${requestId}/document`))
      .attach('file', pdf, {
        filename: 'document.pdf',
        contentType: 'application/pdf',
      })
      .expect(409);
    const reopened = await republishListingAfterRentForProvider(
      prisma,
      provider.id,
      listingId,
    );
    listingId = reopened.id;
    applicationId = (
      await prisma.application.create({
        data: {
          listingId,
          applicantId: applicant.id,
          status: ApplicationStatus.ACTIVE,
          activeAt: new Date(),
        },
      })
    ).id;
    const resumedRequestId = await createRequest();
    const second = await upload(resumedRequestId);
    expect(second.id).not.toBe(file.id);
    await finalize(second);
    expect(
      await prisma.applicationDocumentRequest.count({
        where: { applicationId },
      }),
    ).toBe(1);
    expect(
      await prisma.applicationDocumentFile.count({
        where: { id: { in: [file.id, second.id] } },
      }),
    ).toBe(2);
  });

  it('rolls back availability and audit atomically when activity persistence fails', async () => {
    const file = await upload(await createRequest());
    await database.pool
      .query(`CREATE FUNCTION fail_uploaded_activity() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'Activity persistence failed';END$$;
      CREATE TRIGGER fail_uploaded_activity BEFORE INSERT ON application_activities FOR EACH ROW WHEN(NEW.type='document_uploaded') EXECUTE FUNCTION fail_uploaded_activity()`);
    try {
      await expect(finalize(file)).rejects.toThrow(
        'Activity persistence failed',
      );
    } finally {
      await database.pool.query(
        'DROP TRIGGER fail_uploaded_activity ON application_activities;DROP FUNCTION fail_uploaded_activity()',
      );
    }
    expect(
      (
        await prisma.applicationDocumentFile.findUniqueOrThrow({
          where: { id: file.id },
        })
      ).state,
    ).toBe('PROCESSING');
    expect(
      await prisma.applicationActivity.count({
        where: {
          applicationId,
          type: ApplicationActivityType.DOCUMENT_UPLOADED,
        },
      }),
    ).toBe(0);
    await finalize(file);
    expect(
      (
        await prisma.applicationDocumentFile.findUniqueOrThrow({
          where: { id: file.id },
        })
      ).state,
    ).toBe('AVAILABLE');
  });

  it('preserves failed upload history, retries safely, and requires replacement after a successful upload', async () => {
    const requestId = await createRequest();
    jest
      .spyOn(app.get(ApplicationDocumentStorageService), 'put')
      .mockRejectedValue(new Error('Storage unavailable'));
    await applicant.agent
      .post(path('applicant', `/document-requests/${requestId}/document`))
      .attach('file', pdf, {
        filename: 'document.pdf',
        contentType: 'application/pdf',
      })
      .expect(503);
    const failed = await prisma.applicationDocumentFile.findFirstOrThrow({
      where: { request: { applicationId } },
    });
    expect(failed.state).toBe('FAILED');
    const success = await upload(requestId);
    await finalize(success);
    await applicant.agent
      .post(path('applicant', `/document-requests/${requestId}/document`))
      .attach('file', pdf, {
        filename: 'document.pdf',
        contentType: 'application/pdf',
      })
      .expect(409);
    expect(
      await prisma.applicationDocumentFile.count({
        where: { request: { applicationId } },
      }),
    ).toBe(2);
  });

  describe('Document request cancellation and replacement rules', () => {
    function cancelPath(requestId: string): string {
      return path('provider', `/document-requests/${requestId}/cancel`);
    }

    it('cancels an upload-required request, clears current summaries, and allows re-requesting', async () => {
      const requestId = await createRequest();
      const cancelled = await provider.agent
        .patch(cancelPath(requestId))
        .expect(200);
      expect(cancelled.body).toEqual(
        expect.objectContaining({ id: requestId, status: 'CANCELLED' }),
      );
      expect(
        await prisma.applicationActivity.count({
          where: {
            applicationId,
            type: ApplicationActivityType.DOCUMENT_REQUEST_CANCELLED,
          },
        }),
      ).toBe(1);
      expect(
        await prisma.applicationActivity.count({
          where: {
            applicationId,
            type: ApplicationActivityType.DOCUMENT_REQUESTED,
          },
        }),
      ).toBe(1);
      const workspace = await provider.agent
        .get(`/api/v1/provider/applications/${applicationId}/workspace`)
        .expect(200);
      const summary = body(workspace)['documentsSummary'];
      if (!isRecord(summary) || !isRecord(summary['counts']))
        throw new Error('Expected documentsSummary');
      expect(summary['counts']).toMatchObject({ requestedCount: 0 });
      const list = await provider.agent.get(path('provider')).expect(200);
      expect(list.body).toEqual([
        expect.objectContaining({
          id: requestId,
          status: 'CANCELLED',
          canCancel: false,
        }),
      ]);
      const recreated = await provider.agent
        .post(path('provider'))
        .send({ requests: [{ type: 'SCHUFA' }] })
        .expect(201);
      const created: unknown = recreated.body;
      if (!Array.isArray(created) || !isRecord(created[0]))
        throw new Error('Expected recreated request');
      expect(created[0]['round']).toBe(2);
      expect(created[0]['canCancel']).toBe(true);
      const workspaceAfter = await provider.agent
        .get(`/api/v1/provider/applications/${applicationId}/workspace`)
        .expect(200);
      const documentsSummary = body(workspaceAfter)['documentsSummary'];
      if (!isRecord(documentsSummary))
        throw new Error('Expected documentsSummary');
      const currentRequests = documentsSummary['currentRequests'];
      if (!Array.isArray(currentRequests) || !isRecord(currentRequests[0]))
        throw new Error('Expected currentRequests');
      expect(currentRequests[0]['canCancel']).toBe(true);
      expect(currentRequests[0]['canRequestReplacement']).toBe(false);
      await provider.agent
        .post(path('provider'))
        .send({ requests: [{ type: 'SCHUFA' }] })
        .expect(409);
    });

    it('cancels a failed attempt that never became available', async () => {
      const requestId = await createRequest();
      jest
        .spyOn(app.get(ApplicationDocumentStorageService), 'put')
        .mockRejectedValueOnce(new Error('Storage unavailable'));
      await applicant.agent
        .post(path('applicant', `/document-requests/${requestId}/document`))
        .attach('file', pdf, {
          filename: 'document.pdf',
          contentType: 'application/pdf',
        })
        .expect(503);
      await provider.agent.patch(cancelPath(requestId)).expect(200);
    });

    it('cancels processing, received and reviewed requirements without erasing evidence; rejects repeat closure', async () => {
      const processingId = await createRequest();
      await upload(processingId);
      await provider.agent.patch(cancelPath(processingId)).expect(200);

      const receivedId = await createRequest(
        ApplicationDocumentType.INCOME_PROOF,
      );
      const receivedFile = await upload(receivedId);
      await finalize(receivedFile);
      await expectDocumentEvidencePreserved(prisma, receivedFile.id, () =>
        provider.agent.patch(cancelPath(receivedId)).expect(200),
      );

      const reviewedId = await createRequest(
        ApplicationDocumentType.IDENTITY_DOCUMENT,
      );
      const reviewedFile = await upload(reviewedId);
      await finalize(reviewedFile);
      await app
        .get(ApplicationDocumentService)
        .review(applicationId, reviewedFile.id, providerActor);
      await expectDocumentEvidencePreserved(prisma, reviewedFile.id, () =>
        provider.agent.patch(cancelPath(reviewedId)).expect(200),
      );

      const bareId = await createRequest(
        ApplicationDocumentType.LIABILITY_INSURANCE,
      );
      await provider.agent.patch(cancelPath(bareId)).expect(200);
      await provider.agent.patch(cancelPath(bareId)).expect(409);
    });

    it('serializes cancel against replacement and duplicate cancel attempts', async () => {
      const requestId = await createRequest();
      const results = await Promise.allSettled([
        app
          .get(ApplicationDocumentRequestService)
          .cancel(applicationId, requestId, providerActor),
        app
          .get(ApplicationDocumentRequestService)
          .replace(applicationId, requestId, providerActor),
      ]);
      expect(results.map((result) => result.status).sort()).toEqual([
        'fulfilled',
        'rejected',
      ]);
      expect(
        await prisma.applicationDocumentRequest.count({
          where: { applicationId, closedAt: null },
        }),
      ).toBe(0);
    });

    it('rejects replacement while processing and allows it after finalization', async () => {
      const requestId = await createRequest();
      await upload(requestId);
      await provider.agent
        .post(path('provider', `/document-requests/${requestId}/replacements`))
        .send({})
        .expect(409);
      const file = await prisma.applicationDocumentFile.findFirstOrThrow({
        where: { request: { applicationId } },
      });
      await finalize(file);
      await provider.agent
        .post(path('provider', `/document-requests/${requestId}/replacements`))
        .send({})
        .expect(201);
    });
  });

  it('keeps provider document list canReview aligned with workspace after finalization', async () => {
    const requestId = await createRequest();
    const file = await upload(requestId);
    await finalize(file);
    const workspacePath = `/api/v1/provider/applications/${applicationId}/workspace`;

    function listDocumentCanReview(
      listResponse: Response,
      owner: 'provider' | 'applicant',
    ): boolean {
      const data: unknown = listResponse.body;
      if (!Array.isArray(data)) throw new Error('Expected list');
      let row: Record<string, unknown> | undefined;
      for (const item of data) {
        if (isRecord(item) && item['id'] === requestId) {
          row = item;
          break;
        }
      }
      if (!row || !Array.isArray(row['documents']))
        throw new Error('Expected request row');
      let doc: Record<string, unknown> | undefined;
      for (const item of row['documents']) {
        if (isRecord(item) && item['id'] === file.id) {
          doc = item;
          break;
        }
      }
      if (!doc) throw new Error('Expected document');
      if (owner === 'applicant') expect(doc['canReview']).toBe(false);
      return doc['canReview'] === true;
    }

    async function expectListMatchesWorkspace(listResponse: Response) {
      const workspace = await provider.agent.get(workspacePath).expect(200);
      const summary = body(workspace)['documentsSummary'];
      if (!isRecord(summary) || !isRecord(summary['counts']))
        throw new Error('Expected documentsSummary');
      const currentRequests = summary['currentRequests'];
      if (!Array.isArray(currentRequests))
        throw new Error('Expected currentRequests');
      let workspaceRow: Record<string, unknown> | undefined;
      for (const item of currentRequests) {
        if (isRecord(item) && item['requestId'] === requestId) {
          workspaceRow = item;
          break;
        }
      }
      if (!workspaceRow) throw new Error('Expected workspace row');
      const data: unknown = listResponse.body;
      if (!Array.isArray(data)) throw new Error('Expected list');
      let listRow: Record<string, unknown> | undefined;
      for (const item of data) {
        if (isRecord(item) && item['id'] === requestId) {
          listRow = item;
          break;
        }
      }
      if (!listRow) throw new Error('Expected list row');
      expect(listRow['canCancel']).toBe(workspaceRow['canCancel']);
      expect(listRow['canRequestReplacement']).toBe(
        workspaceRow['canRequestReplacement'],
      );
      return summary['counts'];
    }

    const providerList = await provider.agent.get(path('provider')).expect(200);
    const counts = await expectListMatchesWorkspace(providerList);
    expect(counts).toMatchObject({ reviewRequiredCount: 1 });
    expect(listDocumentCanReview(providerList, 'provider')).toBe(true);
    expect(
      listDocumentCanReview(
        await applicant.agent.get(path('applicant')).expect(200),
        'applicant',
      ),
    ).toBe(false);

    await provider.agent
      .post(path('provider', `/documents/${file.id}/review`))
      .send({ status: 'REVIEWED' })
      .expect(201);

    const providerListAfterReview = await provider.agent
      .get(path('provider'))
      .expect(200);
    const countsAfterReview = await expectListMatchesWorkspace(
      providerListAfterReview,
    );
    expect(countsAfterReview).toMatchObject({ reviewRequiredCount: 0 });
    expect(listDocumentCanReview(providerListAfterReview, 'provider')).toBe(
      false,
    );
  });
});
