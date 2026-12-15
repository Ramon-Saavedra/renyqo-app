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
  binding?: IsolationBinding | null,
): Promise<{ database: string; cluster: string }>;
export interface IsolationBinding {
  version: 1;
  verifiedAt: string;
  target: { database: string; cluster: string };
  reserved: { host: string; port: string; cluster: string }[];
}
export function readIsolationBinding(file?: string): IsolationBinding | null;
export function bindE2EDatabase(
  databaseUrl: string,
  reservedUrls?: readonly string[],
  file?: string,
  replace?: boolean,
): Promise<IsolationBinding>;
export function boundReservedCluster(
  binding: IsolationBinding | null,
  target: { database: string; cluster: string },
  endpoint: { host: string; port: string },
): string | null;
export function isUnavailableTransport(error: unknown): boolean;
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
