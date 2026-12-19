import { SetMetadata } from '@nestjs/common';

export const AUTH_ABUSE_LIMIT_KEY = 'authAbuseLimit';

export type AuthAbuseLimitProfile =
  'login' | 'register' | 'forgotPassword' | 'resetPassword';

export const AuthAbuseLimit = (profile: AuthAbuseLimitProfile) =>
  SetMetadata(AUTH_ABUSE_LIMIT_KEY, profile);
