import { createHash } from 'node:crypto';

import {
  CanActivate,
  type ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';

import { canonicalEmail } from '../identity/canonical-email';
import {
  AUTH_ABUSE_LIMIT_KEY,
  type AuthAbuseLimitProfile,
} from './auth-abuse-limit.decorator';
import { AUTH_ABUSE_LIMITS } from './auth-abuse-limits';
import { InMemoryRateLimitStorage } from '../../security/in-memory-rate-limit.storage';
import {
  resolveHttpClientIp,
  trustProxyEnabled,
} from '../../security/http-client-ip';

export const AUTH_RATE_LIMITED_CODE = 'AUTH_RATE_LIMITED';

function readAccountKey(req: Request): string | undefined {
  const body: unknown = req.body;
  if (typeof body !== 'object' || body === null) return undefined;
  const email = 'email' in body ? body.email : undefined;
  if (typeof email !== 'string' || email.trim() === '') return undefined;
  try {
    return canonicalEmail(email);
  } catch {
    return undefined;
  }
}

@Injectable()
export class AuthAbuseThrottlerGuard implements CanActivate {
  private readonly logger = new Logger(AuthAbuseThrottlerGuard.name);

  constructor(
    private readonly storage: InMemoryRateLimitStorage,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const profile = this.reflector.get<AuthAbuseLimitProfile | undefined>(
      AUTH_ABUSE_LIMIT_KEY,
      context.getHandler(),
    );
    if (!profile) {
      return true;
    }
    const config = AUTH_ABUSE_LIMITS[profile];
    const req = context.switchToHttp().getRequest<Request>();
    const res = context.switchToHttp().getResponse<Response>();
    const trustProxy = trustProxyEnabled(req.app.get('trust proxy'));
    const clientIp = resolveHttpClientIp(req, trustProxy);

    const checks: Array<{
      scope: 'ip' | 'account';
      key: string;
      bucket: (typeof config)['ip'];
    }> = [
      {
        scope: 'ip',
        key: this.hashKey(`auth:${profile}:ip:${clientIp}`),
        bucket: config.ip,
      },
    ];

    const account = readAccountKey(req);
    if (config.account && account) {
      checks.push({
        scope: 'account',
        key: this.hashKey(`auth:${profile}:account:${account}`),
        bucket: config.account,
      });
    }

    for (const check of checks) {
      const result = await this.storage.increment(
        check.key,
        check.bucket.windowMs,
        check.bucket.limit,
        check.bucket.blockMs,
        `auth-${profile}-${check.scope}`,
      );
      if (result.isBlocked) {
        res.setHeader('Retry-After', result.timeToBlockExpire);
        this.logger.warn({
          signal: 'AUTH_RATE_LIMIT_EXCEEDED',
          profile,
          scope: check.scope,
        });
        throw new HttpException(
          {
            statusCode: HttpStatus.TOO_MANY_REQUESTS,
            code: AUTH_RATE_LIMITED_CODE,
            message: 'Too many requests. Please try again later.',
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }

    return true;
  }

  private hashKey(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }
}
