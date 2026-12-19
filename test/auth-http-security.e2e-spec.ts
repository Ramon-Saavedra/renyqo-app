import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { AUTH_ABUSE_LIMITS } from '../src/auth/guards/auth-abuse-limits';
import { CloudinaryService } from '../src/listing-images/cloudinary.service';
import { applyCanonicalSharedE2EProcessEnv } from './e2e-shared-test-env';
import { installE2eSessionMiddleware } from './e2e-session-middleware';

jest.setTimeout(60_000);

function useE2eEnvironment(): void {
  const databaseUrl = process.env['E2E_DATABASE_URL'];
  if (!databaseUrl) {
    throw new Error(
      'E2E_DATABASE_URL is required for auth HTTP security tests.',
    );
  }
  if (process.env['E2E_DATABASE_ALLOW_RESET'] !== 'true') {
    throw new Error('E2E_DATABASE_ALLOW_RESET=true is required.');
  }
  applyCanonicalSharedE2EProcessEnv();
  process.env['SESSION_SECRET'] =
    'e2e-session-secret-at-least-thirty-two-characters';
}

type RateLimitedBody = { code?: string; statusCode?: number };

describe('Auth HTTP security rate limits (E2E)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    useE2eEnvironment();

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(CloudinaryService)
      .useValue({
        uploadBuffer: () => Promise.reject(new Error('not available')),
        deleteByPublicId: () => Promise.resolve(),
      })
      .compile();

    app = moduleRef.createNestApplication();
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
    await app.init();
    await app.listen(0, '127.0.0.1');
  });

  afterAll(async () => {
    await app?.close();
  });

  it('returns AUTH_RATE_LIMITED with Retry-After after login abuse', async () => {
    const server = app.getHttpServer() as import('http').Server;
    const { limit } = AUTH_ABUSE_LIMITS.login.ip;

    for (let index = 0; index < limit; index++) {
      await request(server)
        .post('/api/v1/auth/login')
        .send({
          email: `${randomUUID()}@rate-limit.renyqo.test`,
          password: 'wrong-password',
        })
        .expect(401);
    }

    const limited = await request(server)
      .post('/api/v1/auth/login')
      .send({
        email: `${randomUUID()}@rate-limit.renyqo.test`,
        password: 'wrong-password',
      })
      .expect(429);

    expect((limited.body as RateLimitedBody).code).toBe('AUTH_RATE_LIMITED');
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
  });
});
