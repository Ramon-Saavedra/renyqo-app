import {
  assertDedicatedE2EDatabase,
  databaseEndpoint,
  verifyE2EDatabase,
} from '../scripts/e2e-database.cjs';

export { assertDedicatedE2EDatabase };

const E2E_DATABASE_NAME = 'renyqo_e2e';

function isSafeE2EDatabaseName(name: string): boolean {
  return name.toLowerCase() === E2E_DATABASE_NAME;
}

export function getE2EDatabaseName(databaseUrl: string): string {
  const databaseName = databaseEndpoint(databaseUrl).database;

  if (!databaseName || !isSafeE2EDatabaseName(databaseName)) {
    throw new Error(
      `Destructive E2E cleanup requires a database named "${E2E_DATABASE_NAME}".`,
    );
  }

  return databaseName;
}

export function assertSafeE2EDatabaseUrl(databaseUrl: string): void {
  getE2EDatabaseName(databaseUrl);
}

const databaseUrlNames = [
  'MIGRATION_DATABASE_URL',
  'DATABASE_URL',
  'APPLICATION_DATABASE_URL',
  'DOCUMENT_WORKER_DATABASE_URL',
];
// Capture the original development URLs before canonical E2E setup replaces DATABASE_URL.
const initialDatabaseUrls = databaseUrlNames.flatMap((name) =>
  process.env[name] ? [process.env[name]] : [],
);
export function configuredDatabaseUrls(): string[] {
  return [
    ...new Set([
      ...initialDatabaseUrls,
      ...databaseUrlNames.flatMap((name) => {
        const value = process.env[name];
        return value ? [value] : [];
      }),
    ]),
  ];
}

let verified:
  { key: string; promise: ReturnType<typeof verifyE2EDatabase> } | undefined;
export function verifyIsolatedE2EDatabase(databaseUrl: string) {
  const reserved = configuredDatabaseUrls();
  const key = JSON.stringify([databaseUrl, reserved]);
  if (verified?.key !== key) {
    const request = { key, promise: verifyE2EDatabase(databaseUrl, reserved) };
    verified = request;
    void request.promise.catch(() => {
      if (verified === request) verified = undefined;
    });
  }
  return verified.promise;
}

export function assertIsolatedE2EDatabase(databaseUrl: string): void {
  assertDedicatedE2EDatabase(databaseUrl, configuredDatabaseUrls());
}
