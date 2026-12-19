import { describe, expect, it, jest } from '@jest/globals';

import {
  IN_MEMORY_RATE_LIMIT_MAX_BUCKETS,
  InMemoryRateLimitStorage,
} from './in-memory-rate-limit.storage';

describe('InMemoryRateLimitStorage', () => {
  it('caps distinct bucket keys and fails closed when the store is full', async () => {
    const storage = new InMemoryRateLimitStorage({ maxBuckets: 2 });
    const idle = await storage.increment('a', 60_000, 100, 60_000, 'test');
    expect(idle.isBlocked).toBe(false);
    const second = await storage.increment('b', 60_000, 100, 60_000, 'test');
    expect(second.isBlocked).toBe(false);
    const rejected = await storage.increment('c', 60_000, 100, 60_000, 'test');
    expect(rejected.isBlocked).toBe(true);
    expect(rejected.timeToBlockExpire).toBeGreaterThan(0);
  });

  it('reclaims capacity after buckets expire', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const storage = new InMemoryRateLimitStorage({ maxBuckets: 1 });
    try {
      await storage.increment('a', 1000, 1, 1000, 'test');
      jest.advanceTimersByTime(2000);
      const next = await storage.increment('b', 1000, 1, 1000, 'test');
      expect(next.isBlocked).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  it('matches the documented hard upper bound used by security-link traffic limits', () => {
    expect(IN_MEMORY_RATE_LIMIT_MAX_BUCKETS).toBe(10_000);
  });

  it('does not accumulate permanent bans across repeated block cycles on the same key', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-03-01T00:00:00Z'));
    const storage = new InMemoryRateLimitStorage();
    const ttl = 60_000;
    const blockMs = 60_000;
    const limit = 2;

    try {
      for (let cycle = 0; cycle < 4; cycle++) {
        for (let hit = 0; hit < limit; hit++) {
          const allowed = await storage.increment(
            'account',
            ttl,
            limit,
            blockMs,
            'test',
          );
          expect(allowed.isBlocked).toBe(false);
        }
        const blocked = await storage.increment(
          'account',
          ttl,
          limit,
          blockMs,
          'test',
        );
        expect(blocked.isBlocked).toBe(true);
        jest.advanceTimersByTime(Math.max(ttl, blockMs) + 1);
        const recovered = await storage.increment(
          'account',
          ttl,
          limit,
          blockMs,
          'test',
        );
        expect(recovered.isBlocked).toBe(false);
        jest.advanceTimersByTime(Math.max(ttl, blockMs) + 1);
      }
    } finally {
      jest.useRealTimers();
    }
  });

  it('expires buckets after the window elapses', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const storage = new InMemoryRateLimitStorage();

    try {
      const first = await storage.increment('key', 1000, 1, 1000, 'test');
      expect(first.isBlocked).toBe(false);
      const second = await storage.increment('key', 1000, 1, 1000, 'test');
      expect(second.isBlocked).toBe(true);

      jest.advanceTimersByTime(2000);
      const third = await storage.increment('key', 1000, 1, 1000, 'test');
      expect(third.isBlocked).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });
});
