import session from 'express-session';
import type { Server } from 'node:http';
import {
  Body,
  CanActivate,
  Controller,
  ForbiddenException,
  Get,
  Module,
  Options,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import type { Application } from 'express';
import { afterAll, beforeAll, describe, it, jest } from '@jest/globals';
import request from 'supertest';
import { AuthController } from '../src/auth/auth.controller';
import { AuthAbuseThrottlerGuard } from '../src/auth/guards/auth-abuse-throttler.guard';
import { AuthService } from '../src/auth/auth.service';
import { SessionInfrastructureService } from '../src/auth/session/session-infrastructure.service';
import { RealtimeConnectionsService } from '../src/realtime/realtime-connections.service';
import { configureCsrfProtection } from '../src/security/csrf/csrf-protection';

class MutationDto {
  value?: string;
}

class AuthorizationForbiddenGuard implements CanActivate {
  canActivate(): boolean {
    throw new ForbiddenException('Authorization denied');
  }
}

const TOKEN_ERROR = {
  statusCode: 403,
  code: 'CSRF_TOKEN_INVALID',
  message: 'CSRF token is missing, invalid, or expired',
};
const ORIGIN_ERROR = {
  statusCode: 403,
  code: 'CSRF_ORIGIN_INVALID',
  message: 'Invalid request origin',
};

@Controller('csrf-test')
class CsrfTestController {
  @Get('safe')
  safe(): { ok: boolean } {
    return { ok: true };
  }

  @Options('safe')
  options(): void {}

  @Post('mutation')
  mutation(@Body() body: MutationDto): { value: string | undefined } {
    return { value: body.value };
  }

  @UseGuards(AuthorizationForbiddenGuard)
  @Post('authorization-forbidden')
  authorizationForbidden(): never {
    throw new Error('Authorization guard did not run');
  }
}

@Module({
  controllers: [AuthController, CsrfTestController],
  providers: [
    {
      provide: SessionInfrastructureService,
      useValue: { establishGrant: jest.fn(), revokeGrant: jest.fn() },
    },
    {
      provide: AuthService,
      useValue: {
        register: jest.fn(),
        login: jest.fn(),
        forgotPassword: jest.fn(),
        resetPassword: jest.fn(),
      },
    },
    {
      provide: RealtimeConnectionsService,
      useValue: {
        disconnectSessions: jest.fn(),
      },
    },
  ],
})
class CsrfTestModule {}

describe('CSRF HTTP contract', () => {
  let app: INestApplication;
  let server: Server;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [CsrfTestModule],
    })
      .overrideGuard(AuthAbuseThrottlerGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.use(
      session({
        secret: 'csrf-test-session-secret',
        resave: false,
        saveUninitialized: false,
      }),
    );
    const expressApplication = app
      .getHttpAdapter()
      .getInstance() as Application;
    configureCsrfProtection(expressApplication, 'https://frontend.example');
    await app.init();
    server = app.getHttpServer() as Server;
  });

  afterAll(async () => {
    await app.close();
  });

  it('returns a session-bound token and accepts it for a mutation', async () => {
    const agent = request.agent(server);
    const tokenResponse = await agent
      .get('/api/v1/auth/csrf-token')
      .expect(200);
    const body: unknown = tokenResponse.body;
    if (
      typeof body !== 'object' ||
      body === null ||
      !('csrfToken' in body) ||
      typeof body.csrfToken !== 'string'
    ) {
      throw new Error('CSRF token response is invalid');
    }
    const token = body.csrfToken;

    await agent
      .post('/api/v1/csrf-test/mutation')
      .set('Origin', 'https://frontend.example')
      .set('X-CSRF-Token', token)
      .send({ value: 'accepted' })
      .expect(201, { value: 'accepted' });

    await request(server)
      .post('/api/v1/csrf-test/mutation')
      .set('Origin', 'https://frontend.example')
      .set('X-CSRF-Token', token)
      .send({ value: 'rejected' })
      .expect(403, TOKEN_ERROR);
  });

  it('rejects a mutation without a token or with a mismatched Origin', async () => {
    const agent = request.agent(server);
    await agent.get('/api/v1/auth/csrf-token').expect(200);

    await agent
      .post('/api/v1/csrf-test/mutation')
      .set('Origin', 'https://frontend.example')
      .send({ value: 'rejected' })
      .expect(403, TOKEN_ERROR);

    const tokenResponse = await agent
      .get('/api/v1/auth/csrf-token')
      .expect(200);
    const body: unknown = tokenResponse.body;
    if (
      typeof body !== 'object' ||
      body === null ||
      !('csrfToken' in body) ||
      typeof body.csrfToken !== 'string'
    ) {
      throw new Error('CSRF token response is invalid');
    }

    await agent
      .post('/api/v1/csrf-test/mutation')
      .set('Origin', 'https://frontend.example')
      .set('X-CSRF-Token', `${body.csrfToken}-invalid`)
      .send({ value: 'rejected' })
      .expect(403, TOKEN_ERROR);

    await agent
      .post('/api/v1/csrf-test/mutation')
      .set('Origin', 'https://attacker.example')
      .send({ value: 'rejected' })
      .expect(403, ORIGIN_ERROR);
  });

  it('supports a valid Referer and rejects invalid or conflicting origins', async () => {
    const agent = request.agent(server);
    const tokenResponse = await agent
      .get('/api/v1/auth/csrf-token')
      .expect(200);
    const body: unknown = tokenResponse.body;
    if (
      typeof body !== 'object' ||
      body === null ||
      !('csrfToken' in body) ||
      typeof body.csrfToken !== 'string'
    ) {
      throw new Error('CSRF token response is invalid');
    }

    await agent
      .post('/api/v1/csrf-test/mutation')
      .set('Referer', 'https://frontend.example/account')
      .set('X-CSRF-Token', body.csrfToken)
      .send({ value: 'accepted' })
      .expect(201, { value: 'accepted' });

    await agent
      .post('/api/v1/csrf-test/mutation')
      .set('Referer', 'https://attacker.example/account')
      .set('X-CSRF-Token', body.csrfToken)
      .send({ value: 'rejected' })
      .expect(403, ORIGIN_ERROR);

    await agent
      .post('/api/v1/csrf-test/mutation')
      .set('Origin', 'https://attacker.example')
      .set('Referer', 'https://frontend.example/account')
      .set('X-CSRF-Token', body.csrfToken)
      .send({ value: 'rejected' })
      .expect(403, ORIGIN_ERROR);
  });

  it('leaves safe methods unprotected', async () => {
    const agent = request.agent(server);
    await agent.get('/api/v1/csrf-test/safe').expect(200, { ok: true });
    await agent.head('/api/v1/csrf-test/safe').expect(200);
    await agent.options('/api/v1/csrf-test/safe').expect(200);
  });

  it('preserves an authorization 403 after CSRF validation succeeds', async () => {
    const agent = request.agent(server);
    const tokenResponse = await agent
      .get('/api/v1/auth/csrf-token')
      .expect(200);
    const body: unknown = tokenResponse.body;
    if (
      typeof body !== 'object' ||
      body === null ||
      !('csrfToken' in body) ||
      typeof body.csrfToken !== 'string'
    ) {
      throw new Error('CSRF token response is invalid');
    }

    await agent
      .post('/api/v1/csrf-test/authorization-forbidden')
      .set('Origin', 'https://frontend.example')
      .set('X-CSRF-Token', body.csrfToken)
      .expect(403, {
        statusCode: 403,
        message: 'Authorization denied',
        error: 'Forbidden',
      });
  });
});
