import {
  envToken,
  parseBooleanEnv,
  parseBoundedIntEnv,
  parsePositiveIntEnv,
  parseSafePositiveIntEnv,
  parseStrictBooleanEnv,
} from './env-parsers';

function read(config: Record<string, unknown>, key: string): unknown {
  return config[key] ?? process.env[key];
}

export function collectOperationalEnvErrors(
  config: Record<string, unknown>,
): string[] {
  const errors: string[] = [];
  const tryPush = (callback: () => void) => {
    try {
      callback();
    } catch (error) {
      if (error instanceof Error) errors.push(error.message);
    }
  };

  tryPush(() => validateRealtimeEnv(config));
  tryPush(() => validateOutboxEnv(config));
  tryPush(() => validateViewingExpiryEnv(config));
  tryPush(() => validateDatabaseUrlContracts(config));

  const nodeEnv = read(config, 'NODE_ENV');
  const frontend = read(config, 'FRONTEND_URL');
  if (nodeEnv === 'production' && !normalizeString(frontend)) {
    errors.push('FRONTEND_URL is required in production');
  }

  return errors;
}

function validateRealtimeEnv(config: Record<string, unknown>): void {
  const enabled = parseStrictBooleanEnv(
    read(config, 'REALTIME_ENABLED'),
    ['true', 'false', '1', '0'],
    'REALTIME_ENABLED',
  );
  const frontend = normalizeString(read(config, 'FRONTEND_URL'));
  if (enabled && !frontend) {
    throw new Error('FRONTEND_URL required for realtime');
  }
  parseSafePositiveIntEnv(
    read(config, 'REALTIME_SESSION_RECHECK_INTERVAL_MS'),
    15_000,
    'REALTIME_SESSION_RECHECK_INTERVAL_MS',
  );
  parseSafePositiveIntEnv(
    read(config, 'REALTIME_MAX_CONNECTIONS_PER_SESSION'),
    5,
    'REALTIME_MAX_CONNECTIONS_PER_SESSION',
  );
  parseSafePositiveIntEnv(
    read(config, 'REALTIME_MAX_CONNECTIONS'),
    1000,
    'REALTIME_MAX_CONNECTIONS',
  );
  parseSafePositiveIntEnv(
    read(config, 'REALTIME_HANDSHAKES_PER_IP_PER_MINUTE'),
    60,
    'REALTIME_HANDSHAKES_PER_IP_PER_MINUTE',
  );
}

function validateOutboxEnv(config: Record<string, unknown>): void {
  const realtimeEnabled = parseBooleanEnv(
    read(config, 'REALTIME_ENABLED'),
    false,
    'REALTIME_ENABLED',
  );
  const dispatchEnabled = parseBooleanEnv(
    read(config, 'OUTBOX_DISPATCH_ENABLED'),
    false,
    'OUTBOX_DISPATCH_ENABLED',
  );
  if (dispatchEnabled && !realtimeEnabled) {
    throw new Error(
      'OUTBOX_DISPATCH_ENABLED requires REALTIME_ENABLED=true. HTTP remains authoritative.',
    );
  }
  parsePositiveIntEnv(
    read(config, 'OUTBOX_POLL_INTERVAL_MS'),
    1000,
    'OUTBOX_POLL_INTERVAL_MS',
  );
  parsePositiveIntEnv(
    read(config, 'OUTBOX_BATCH_SIZE'),
    50,
    'OUTBOX_BATCH_SIZE',
  );
  parsePositiveIntEnv(
    read(config, 'OUTBOX_LEASE_MS'),
    30_000,
    'OUTBOX_LEASE_MS',
  );
  parsePositiveIntEnv(
    read(config, 'OUTBOX_MAX_ATTEMPTS'),
    25,
    'OUTBOX_MAX_ATTEMPTS',
  );
  parsePositiveIntEnv(
    read(config, 'OUTBOX_RETENTION_DAYS'),
    7,
    'OUTBOX_RETENTION_DAYS',
  );
  parsePositiveIntEnv(
    read(config, 'OUTBOX_RETENTION_BATCH_SIZE'),
    500,
    'OUTBOX_RETENTION_BATCH_SIZE',
  );
}

function validateViewingExpiryEnv(config: Record<string, unknown>): void {
  const enabledRaw = envToken(read(config, 'VIEWING_EXPIRY_ENABLED'));
  if (enabledRaw !== '' && !['true', 'false'].includes(enabledRaw)) {
    throw new Error('VIEWING_EXPIRY_ENABLED must be true or false');
  }
  parseBoundedIntEnv(
    read(config, 'VIEWING_EXPIRY_INTERVAL_MS'),
    30_000,
    1000,
    3_600_000,
    'Viewing expiry interval',
  );
  parseBoundedIntEnv(
    read(config, 'VIEWING_EXPIRY_BATCH_SIZE'),
    50,
    1,
    500,
    'Viewing expiry batch size',
  );
}

function validateDatabaseUrlContracts(config: Record<string, unknown>): void {
  const databaseUrl = normalizeString(read(config, 'DATABASE_URL'));
  if (!databaseUrl) return;

  const nodeEnv = read(config, 'NODE_ENV');
  if (nodeEnv === 'test') {
    return;
  }

  const applicationUrl = normalizeString(
    read(config, 'APPLICATION_DATABASE_URL'),
  );
  if (
    applicationUrl &&
    !sameRuntimeDatabaseIdentity(databaseUrl, applicationUrl)
  ) {
    throw new Error(
      'APPLICATION_DATABASE_URL must identify the same runtime database login as DATABASE_URL',
    );
  }

  const migrationUrl = normalizeString(read(config, 'MIGRATION_DATABASE_URL'));
  if (migrationUrl && sameRuntimeDatabaseIdentity(databaseUrl, migrationUrl)) {
    throw new Error(
      'DATABASE_URL must not use the migration administrator login',
    );
  }
}

function normalizeString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function sameRuntimeDatabaseIdentity(left: string, right: string): boolean {
  const a = new URL(left);
  const b = new URL(right);
  return (
    a.protocol === b.protocol &&
    a.hostname === b.hostname &&
    a.port === b.port &&
    a.pathname === b.pathname &&
    a.username === b.username
  );
}
