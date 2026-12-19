import type { InjectionToken } from '@nestjs/common';

export type InMemoryRateLimitModuleOptions = {
  maxBuckets?: number;
};

export const IN_MEMORY_RATE_LIMIT_OPTIONS: InjectionToken<InMemoryRateLimitModuleOptions> =
  Symbol('IN_MEMORY_RATE_LIMIT_OPTIONS');
