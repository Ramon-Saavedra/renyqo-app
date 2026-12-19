import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  parseSafePositiveIntEnv,
  parseStrictBooleanEnv,
} from '../config/env-parsers';

export const REALTIME_MAX_PACKET_BYTES = 4096;

@Injectable()
export class RealtimeConfigService {
  readonly enabled: boolean;
  readonly origin: string;
  readonly recheckMs: number;
  readonly sessionLimit: number;
  readonly connectionLimit: number;
  readonly handshakeLimit: number;
  readonly handshakeWindowMs = 60_000;

  constructor(config: ConfigService) {
    this.enabled = parseStrictBooleanEnv(
      config.get('REALTIME_ENABLED'),
      ['true', 'false', '1', '0'],
      'REALTIME_ENABLED',
    );
    const frontend = config.get<string>('FRONTEND_URL');
    if (this.enabled && !frontend)
      throw new Error('FRONTEND_URL required for realtime');
    this.origin = new URL(frontend ?? 'http://localhost:3001').origin;
    this.recheckMs = parseSafePositiveIntEnv(
      config.get('REALTIME_SESSION_RECHECK_INTERVAL_MS'),
      15_000,
      'REALTIME_SESSION_RECHECK_INTERVAL_MS',
    );
    this.sessionLimit = parseSafePositiveIntEnv(
      config.get('REALTIME_MAX_CONNECTIONS_PER_SESSION'),
      5,
      'REALTIME_MAX_CONNECTIONS_PER_SESSION',
    );
    this.connectionLimit = parseSafePositiveIntEnv(
      config.get('REALTIME_MAX_CONNECTIONS'),
      1000,
      'REALTIME_MAX_CONNECTIONS',
    );
    this.handshakeLimit = parseSafePositiveIntEnv(
      config.get('REALTIME_HANDSHAKES_PER_IP_PER_MINUTE'),
      60,
      'REALTIME_HANDSHAKES_PER_IP_PER_MINUTE',
    );
  }
}
