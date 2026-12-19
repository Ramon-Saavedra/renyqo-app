import type { Request } from 'express';

export function trustProxyEnabled(trustProxy: unknown): boolean {
  return trustProxy === true || trustProxy === 1 || trustProxy === '1';
}

export function resolveHttpClientIp(req: Request, trustProxy: boolean): string {
  if (!trustProxy) {
    return req.socket.remoteAddress ?? 'unknown';
  }
  return req.ip ?? req.socket.remoteAddress ?? 'unknown';
}
