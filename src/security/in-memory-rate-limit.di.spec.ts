import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { describe, expect, it } from '@jest/globals';

import { ApplicationActionThrottlerStorage } from '../applications/application-action-throttler.storage';
import { AuthAbuseThrottlerGuard } from '../auth/guards/auth-abuse-throttler.guard';
import { IN_MEMORY_RATE_LIMIT_OPTIONS } from './in-memory-rate-limit.tokens';
import {
  IN_MEMORY_RATE_LIMIT_MAX_BUCKETS,
  InMemoryRateLimitStorage,
} from './in-memory-rate-limit.storage';

describe('InMemoryRateLimitStorage Nest providers', () => {
  it('registers InMemoryRateLimitStorage with the production bucket cap by default', async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [InMemoryRateLimitStorage],
    }).compile();

    const storage = moduleRef.get(InMemoryRateLimitStorage);
    const full = await storage.increment(
      'probe',
      60_000,
      IN_MEMORY_RATE_LIMIT_MAX_BUCKETS,
      60_000,
      'di',
    );
    expect(full.isBlocked).toBe(false);
  });

  it('honours IN_MEMORY_RATE_LIMIT_OPTIONS for isolated caps', async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        {
          provide: IN_MEMORY_RATE_LIMIT_OPTIONS,
          useValue: { maxBuckets: 1 },
        },
        InMemoryRateLimitStorage,
      ],
    }).compile();

    const storage = moduleRef.get(InMemoryRateLimitStorage);
    await storage.increment('a', 60_000, 100, 60_000, 'di');
    const rejected = await storage.increment('b', 60_000, 100, 60_000, 'di');
    expect(rejected.isBlocked).toBe(true);
  });

  it('wires ApplicationActionThrottlerStorage and AuthAbuseThrottlerGuard', async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        InMemoryRateLimitStorage,
        ApplicationActionThrottlerStorage,
        AuthAbuseThrottlerGuard,
        Reflector,
      ],
    }).compile();

    expect(moduleRef.get(ApplicationActionThrottlerStorage)).toBeInstanceOf(
      ApplicationActionThrottlerStorage,
    );
    expect(moduleRef.get(AuthAbuseThrottlerGuard)).toBeInstanceOf(
      AuthAbuseThrottlerGuard,
    );
    expect(moduleRef.get(InMemoryRateLimitStorage)).not.toBe(
      moduleRef.get(ApplicationActionThrottlerStorage),
    );
  });
});
