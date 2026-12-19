import type { Request } from 'express';
import { describe, expect, it } from '@jest/globals';

import { resolveHttpClientIp, trustProxyEnabled } from './http-client-ip';

function makeReq(
  init: Partial<Request> & {
    remoteAddress?: string;
    trustProxy?: boolean;
    ip?: string;
    forwardedFor?: string;
  },
): Request {
  return {
    app: { get: () => init.trustProxy ?? false },
    ip: init.ip,
    socket: { remoteAddress: init.remoteAddress ?? '10.0.0.8' },
    headers: init.forwardedFor ? { 'x-forwarded-for': init.forwardedFor } : {},
  } as unknown as Request;
}

describe('resolveHttpClientIp', () => {
  it('ignores forwarded headers when trust proxy is disabled', () => {
    const req = makeReq({
      remoteAddress: '10.0.0.8',
      forwardedFor: '203.0.113.9',
      ip: '203.0.113.9',
      trustProxy: false,
    });
    expect(resolveHttpClientIp(req, false)).toBe('10.0.0.8');
  });

  it('uses express-derived client ip when trust proxy is enabled', () => {
    const req = makeReq({
      remoteAddress: '10.0.0.8',
      ip: '203.0.113.9',
      trustProxy: true,
    });
    expect(resolveHttpClientIp(req, true)).toBe('203.0.113.9');
  });

  it('recognizes trust proxy settings from express', () => {
    expect(trustProxyEnabled(true)).toBe(true);
    expect(trustProxyEnabled(1)).toBe(true);
    expect(trustProxyEnabled(false)).toBe(false);
  });
});
