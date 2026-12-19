import type { AuthAbuseLimitProfile } from './auth-abuse-limit.decorator';

export type AuthAbuseBucketConfig = {
  limit: number;
  windowMs: number;
  blockMs: number;
};

export type AuthAbuseProfileConfig = {
  ip: AuthAbuseBucketConfig;
  account?: AuthAbuseBucketConfig;
};

export const AUTH_ABUSE_LIMITS: Record<
  AuthAbuseLimitProfile,
  AuthAbuseProfileConfig
> = {
  login: {
    ip: { limit: 30, windowMs: 900_000, blockMs: 900_000 },
    account: { limit: 20, windowMs: 900_000, blockMs: 900_000 },
  },
  register: {
    ip: { limit: 10, windowMs: 3_600_000, blockMs: 3_600_000 },
    account: { limit: 5, windowMs: 3_600_000, blockMs: 3_600_000 },
  },
  forgotPassword: {
    ip: { limit: 10, windowMs: 3_600_000, blockMs: 3_600_000 },
    account: { limit: 5, windowMs: 3_600_000, blockMs: 3_600_000 },
  },
  resetPassword: {
    ip: { limit: 30, windowMs: 3_600_000, blockMs: 3_600_000 },
  },
};
