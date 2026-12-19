import type { NextFunction, Request, Response } from 'express';

const API_CSP = "default-src 'none'; frame-ancestors 'none'";

export type HttpSecurityHeaderOptions = {
  hsts: boolean;
};

export function applyHttpSecurityHeaders(
  res: Response,
  options: HttpSecurityHeaderOptions,
): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader(
    'Permissions-Policy',
    'camera=(), microphone=(), geolocation=(), payment=()',
  );
  res.setHeader('Content-Security-Policy', API_CSP);
  if (options.hsts) {
    res.setHeader(
      'Strict-Transport-Security',
      'max-age=31536000; includeSubDomains',
    );
  }
}

export function createHttpSecurityHeadersMiddleware(
  options: HttpSecurityHeaderOptions,
) {
  return (_req: Request, res: Response, next: NextFunction): void => {
    applyHttpSecurityHeaders(res, options);
    next();
  };
}
