export function databaseEndpoint(databaseUrl: string): {
  host: string;
  port: string;
  database: string;
};

export function assertDedicatedE2EDatabase(
  databaseUrl: string,
  reservedUrls?: readonly string[],
): void;

export function classifyMigrationHistory(
  records: readonly {
    name: string;
    checksum: string;
    finished: boolean;
    rolledBack: boolean;
  }[],
  files: readonly { name: string; checksum: string }[],
): {
  missing: string[];
  unexpected: string[];
  checksumMismatches: string[];
  unresolved: string[];
  duplicateNames: string[];
  outOfOrder: string[];
  deployable: boolean;
};

export function verifyE2EDatabase(
  databaseUrl: string,
  reservedUrls?: readonly string[],
): Promise<{ database: string; cluster: string }>;
export function readMigrationHistory(
  databaseUrl: string,
): Promise<
  { name: string; checksum: string; finished: boolean; rolledBack: boolean }[]
>;

export function migrationChecksum(contents: Buffer | string): string;

export function loadMigrationFiles(root?: string): {
  name: string;
  checksum: string;
}[];

export function resolvedConfiguration(
  env?: Record<string, string | undefined>,
  root?: string,
): {
  e2eUrl: string;
  allowReset: boolean;
  reservedUrls: string[];
};
