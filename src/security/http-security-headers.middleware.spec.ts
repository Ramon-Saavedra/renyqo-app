import { describe, expect, it } from '@jest/globals';
import type { Response } from 'express';

import {
  applyHttpSecurityHeaders,
  createHttpSecurityHeadersMiddleware,
} from './http-security-headers.middleware';

function makeRes(): Response {
  const headers = new Map<string, string>();
  return {
    setHeader: (key: string, value: string) => {
      headers.set(key, value);
    },
    getHeader: (key: string) => headers.get(key),
  } as unknown as Response;
}

describe('http security headers', () => {
  it('sets baseline API headers without HSTS in non-TLS mode', () => {
    const res = makeRes();
    applyHttpSecurityHeaders(res, { hsts: false });
    expect(res.getHeader('X-Content-Type-Options')).toBe('nosniff');
    expect(res.getHeader('X-Frame-Options')).toBe('DENY');
    expect(res.getHeader('Referrer-Policy')).toBe(
      'strict-origin-when-cross-origin',
    );
    expect(res.getHeader('Content-Security-Policy')).toContain(
      "frame-ancestors 'none'",
    );
    expect(res.getHeader('Strict-Transport-Security')).toBeUndefined();
  });

  it('adds HSTS when HTTPS termination is configured', () => {
    const res = makeRes();
    applyHttpSecurityHeaders(res, { hsts: true });
    expect(res.getHeader('Strict-Transport-Security')).toContain(
      'max-age=31536000',
    );
  });

  it('applies headers through middleware', () => {
    const res = makeRes();
    const next = jest.fn();
    createHttpSecurityHeadersMiddleware({ hsts: false })(
      {} as never,
      res,
      next,
    );
    expect(res.getHeader('X-Content-Type-Options')).toBe('nosniff');
    expect(next).toHaveBeenCalled();
  });
});
