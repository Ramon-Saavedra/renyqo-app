import {
  type ExecutionContext,
  HttpException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { Request, Response } from 'express';

import { AUTH_ABUSE_LIMIT_KEY } from './auth-abuse-limit.decorator';
import { AUTH_ABUSE_LIMITS } from './auth-abuse-limits';
import { AuthAbuseThrottlerGuard } from './auth-abuse-throttler.guard';
import { InMemoryRateLimitStorage } from '../../security/in-memory-rate-limit.storage';

function makeContext(
  profile: string | undefined,
  req: Partial<Request>,
  res: Response,
): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => req as Request,
      getResponse: () => res,
    }),
    getHandler: () => ({}) as never,
  } as unknown as ExecutionContext;
}

describe('AuthAbuseThrottlerGuard', () => {
  let storage: InMemoryRateLimitStorage;
  let reflector: Reflector;
  let guard: AuthAbuseThrottlerGuard;

  beforeEach(() => {
    storage = new InMemoryRateLimitStorage();
    reflector = new Reflector();
    guard = new AuthAbuseThrottlerGuard(storage, reflector);
    jest.spyOn(reflector, 'get').mockImplementation((key) => {
      if (key === AUTH_ABUSE_LIMIT_KEY) return 'login';
      return undefined;
    });
  });

  it('allows legitimate authentication attempts', async () => {
    const headers = new Map<string, string>();
    const res = {
      setHeader: (key: string, value: string) => headers.set(key, value),
    } as unknown as Response;
    const req = {
      app: { get: () => false },
      socket: { remoteAddress: '10.0.0.8' },
      body: { email: 'User@Example.com', password: 'x' },
    } as unknown as Request;

    await expect(
      guard.canActivate(makeContext('login', req, res)),
    ).resolves.toBe(true);
  });

  it('enforces independent IP limits with retry-after', async () => {
    const headers = new Map<string, string | number>();
    const res = {
      setHeader: (key: string, value: string | number) =>
        headers.set(key, value),
    } as unknown as Response;
    const req = {
      app: { get: () => false },
      socket: { remoteAddress: '10.0.0.8' },
      body: { password: 'x' },
    } as unknown as Request;

    const { limit } = AUTH_ABUSE_LIMITS.login.ip;
    for (let index = 0; index <= limit; index++) {
      if (index < limit) {
        await expect(
          guard.canActivate(makeContext('login', req, res)),
        ).resolves.toBe(true);
        continue;
      }
      await expect(
        guard.canActivate(makeContext('login', req, res)),
      ).rejects.toMatchObject({
        response: { code: 'AUTH_RATE_LIMITED' },
        status: 429,
      });
    }
    expect(headers.get('Retry-After')).toEqual(expect.any(Number));
  });

  it('enforces account limits using normalized email', async () => {
    const headers = new Map<string, string | number>();
    const res = {
      setHeader: (key: string, value: string | number) =>
        headers.set(key, value),
    } as unknown as Response;

    const { limit } = AUTH_ABUSE_LIMITS.login.account!;
    for (let index = 0; index <= limit; index++) {
      const req = {
        app: { get: () => false },
        socket: { remoteAddress: `10.0.0.${index + 1}` },
        body: { email: '  Victim@Example.COM  ', password: 'x' },
      } as unknown as Request;
      if (index < limit) {
        await expect(
          guard.canActivate(makeContext('login', req, res)),
        ).resolves.toBe(true);
        continue;
      }
      await expect(
        guard.canActivate(makeContext('login', req, res)),
      ).rejects.toBeInstanceOf(HttpException);
    }
  });

  it('skips limits without profile metadata', async () => {
    jest.spyOn(reflector, 'get').mockReturnValue(undefined);
    const res = {} as Response;
    const req = {
      app: { get: () => false },
      socket: {},
      body: {},
    } as unknown as Request;
    await expect(
      guard.canActivate(makeContext(undefined, req, res)),
    ).resolves.toBe(true);
  });

  it('recovers the account across repeated distributed lockout waves without cumulative ban', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-02-01T00:00:00Z'));
    const headers = new Map<string, string | number>();
    const res = {
      setHeader: (key: string, value: string | number) =>
        headers.set(key, value),
    } as unknown as Response;
    const { limit, blockMs, windowMs } = AUTH_ABUSE_LIMITS.login.account!;
    const advancePastCycle = () => {
      jest.advanceTimersByTime(Math.max(blockMs, windowMs) + 1);
    };
    let sourceIp = 1;
    const loginFromIp = (octet: number) =>
      ({
        app: { get: () => false },
        socket: { remoteAddress: `198.51.100.${octet}` },
        body: { email: 'victim@example.com', password: 'x' },
      }) as unknown as Request;

    try {
      for (let cycle = 0; cycle < 3; cycle++) {
        for (let index = 0; index < limit; index++) {
          await expect(
            guard.canActivate(
              makeContext('login', loginFromIp(sourceIp++), res),
            ),
          ).resolves.toBe(true);
        }
        await expect(
          guard.canActivate(makeContext('login', loginFromIp(sourceIp++), res)),
        ).rejects.toBeInstanceOf(HttpException);

        advancePastCycle();
        await expect(
          guard.canActivate(makeContext('login', loginFromIp(sourceIp++), res)),
        ).resolves.toBe(true);
        advancePastCycle();
      }
    } finally {
      jest.useRealTimers();
    }
  });

  it('releases account buckets after the block window without persisting lockouts', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const headers = new Map<string, string | number>();
    const res = {
      setHeader: (key: string, value: string | number) =>
        headers.set(key, value),
    } as unknown as Response;
    const { limit, blockMs } = AUTH_ABUSE_LIMITS.login.account!;

    try {
      for (let index = 0; index <= limit; index++) {
        const req = {
          app: { get: () => false },
          socket: { remoteAddress: `198.51.100.${index + 1}` },
          body: { email: 'victim@example.com', password: 'x' },
        } as unknown as Request;
        if (index < limit) {
          await expect(
            guard.canActivate(makeContext('login', req, res)),
          ).resolves.toBe(true);
        } else {
          await expect(
            guard.canActivate(makeContext('login', req, res)),
          ).rejects.toBeInstanceOf(HttpException);
        }
      }

      jest.advanceTimersByTime(blockMs + 1);
      const req = {
        app: { get: () => false },
        socket: { remoteAddress: '198.51.100.99' },
        body: { email: 'victim@example.com', password: 'x' },
      } as unknown as Request;
      await expect(
        guard.canActivate(makeContext('login', req, res)),
      ).resolves.toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not throw UnauthorizedException for missing auth context', async () => {
    const res = {} as Response;
    const req = {
      app: { get: () => false },
      socket: { remoteAddress: '10.0.0.8' },
      body: {},
    } as unknown as Request;
    await expect(
      guard.canActivate(makeContext('login', req, res)),
    ).resolves.toBe(true);
    expect(UnauthorizedException).toBeDefined();
  });
});
