import {
  Inject,
  Injectable,
  Optional,
  type OnApplicationShutdown,
} from '@nestjs/common';
import type { ThrottlerStorage } from '@nestjs/throttler';
import {
  IN_MEMORY_RATE_LIMIT_OPTIONS,
  type InMemoryRateLimitModuleOptions,
} from './in-memory-rate-limit.tokens';

type RateLimitBucket = {
  totalHits: number;
  expiresAt: number;
  blockedUntil: number;
  cleanupTimer?: NodeJS.Timeout;
};

export type RateLimitResult = {
  totalHits: number;
  timeToExpire: number;
  isBlocked: boolean;
  timeToBlockExpire: number;
};

export const IN_MEMORY_RATE_LIMIT_MAX_BUCKETS = 10_000;

@Injectable()
export class InMemoryRateLimitStorage
  implements ThrottlerStorage, OnApplicationShutdown
{
  private readonly buckets = new Map<string, RateLimitBucket>();

  private readonly maxBuckets: number;

  constructor(
    @Optional()
    @Inject(IN_MEMORY_RATE_LIMIT_OPTIONS)
    options?: InMemoryRateLimitModuleOptions | null,
  ) {
    this.maxBuckets = options?.maxBuckets ?? IN_MEMORY_RATE_LIMIT_MAX_BUCKETS;
  }

  private isBucketExpired(bucket: RateLimitBucket, now: number): boolean {
    return bucket.expiresAt <= now && bucket.blockedUntil <= now;
  }

  private evictExpiredBuckets(now: number): void {
    for (const [key, entry] of this.buckets) {
      if (!this.isBucketExpired(entry, now)) continue;
      if (entry.cleanupTimer) {
        clearTimeout(entry.cleanupTimer);
      }
      this.buckets.delete(key);
    }
  }

  private failClosed(): RateLimitResult {
    return {
      totalHits: 0,
      timeToExpire: 0,
      isBlocked: true,
      timeToBlockExpire: 60,
    };
  }

  increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<RateLimitResult> {
    void throttlerName;
    const now = Date.now();
    let bucket = this.buckets.get(key);

    if (!bucket || this.isBucketExpired(bucket, now)) {
      if (bucket) {
        clearTimeout(bucket.cleanupTimer);
      } else {
        this.evictExpiredBuckets(now);
        if (this.buckets.size >= this.maxBuckets) {
          return Promise.resolve(this.failClosed());
        }
      }
      bucket = {
        totalHits: 0,
        expiresAt: now + ttl,
        blockedUntil: 0,
      };
      this.buckets.set(key, bucket);
    }

    if (bucket.blockedUntil <= now) {
      if (bucket.expiresAt <= now) {
        bucket.totalHits = 0;
        bucket.expiresAt = now + ttl;
      }
      bucket.totalHits++;
      if (bucket.totalHits > limit) {
        bucket.blockedUntil = now + blockDuration;
      }
    }

    this.scheduleCleanup(key, bucket);

    return Promise.resolve({
      totalHits: bucket.totalHits,
      timeToExpire: Math.max(0, Math.ceil((bucket.expiresAt - now) / 1000)),
      isBlocked: bucket.blockedUntil > now,
      timeToBlockExpire: Math.max(
        0,
        Math.ceil((bucket.blockedUntil - now) / 1000),
      ),
    });
  }

  onApplicationShutdown(): void {
    for (const bucket of this.buckets.values()) {
      if (bucket.cleanupTimer) {
        clearTimeout(bucket.cleanupTimer);
      }
    }
    this.buckets.clear();
  }

  private scheduleCleanup(key: string, bucket: RateLimitBucket): void {
    if (bucket.cleanupTimer) {
      clearTimeout(bucket.cleanupTimer);
    }
    const cleanupAt = Math.max(bucket.expiresAt, bucket.blockedUntil);
    bucket.cleanupTimer = setTimeout(
      () => {
        if (this.buckets.get(key) === bucket) {
          this.buckets.delete(key);
        }
      },
      Math.max(1, cleanupAt - Date.now() + 1),
    );
    bucket.cleanupTimer.unref();
  }
}
