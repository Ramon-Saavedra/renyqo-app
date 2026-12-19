import { Injectable, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { parseBooleanEnv, parsePositiveIntEnv } from '../config/env-parsers';

@Injectable()
export class OutboxConfigService implements OnModuleInit {
  readonly dispatchEnabled: boolean;
  readonly pollIntervalMs: number;
  readonly batchSize: number;
  readonly leaseMs: number;
  readonly maxAttempts: number;
  readonly retentionDays: number;
  readonly retentionBatchSize: number;
  private readonly realtimeEnabled: boolean;

  constructor(config: ConfigService) {
    this.realtimeEnabled = parseBooleanEnv(
      config.get<string>('REALTIME_ENABLED'),
      false,
      'REALTIME_ENABLED',
    );
    this.dispatchEnabled = parseBooleanEnv(
      config.get<string>('OUTBOX_DISPATCH_ENABLED'),
      false,
      'OUTBOX_DISPATCH_ENABLED',
    );
    this.pollIntervalMs = parsePositiveIntEnv(
      config.get<string>('OUTBOX_POLL_INTERVAL_MS'),
      1000,
      'OUTBOX_POLL_INTERVAL_MS',
    );
    this.batchSize = parsePositiveIntEnv(
      config.get<string>('OUTBOX_BATCH_SIZE'),
      50,
      'OUTBOX_BATCH_SIZE',
    );
    this.leaseMs = parsePositiveIntEnv(
      config.get<string>('OUTBOX_LEASE_MS'),
      30_000,
      'OUTBOX_LEASE_MS',
    );
    this.maxAttempts = parsePositiveIntEnv(
      config.get<string>('OUTBOX_MAX_ATTEMPTS'),
      25,
      'OUTBOX_MAX_ATTEMPTS',
    );
    this.retentionDays = parsePositiveIntEnv(
      config.get<string>('OUTBOX_RETENTION_DAYS'),
      7,
      'OUTBOX_RETENTION_DAYS',
    );
    this.retentionBatchSize = parsePositiveIntEnv(
      config.get<string>('OUTBOX_RETENTION_BATCH_SIZE'),
      500,
      'OUTBOX_RETENTION_BATCH_SIZE',
    );
  }

  onModuleInit(): void {
    if (this.dispatchEnabled && !this.realtimeEnabled) {
      throw new Error(
        'OUTBOX_DISPATCH_ENABLED requires REALTIME_ENABLED=true. HTTP remains authoritative.',
      );
    }
  }
}
