import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Pool } from 'pg';

const privileges = readFileSync(
  join(__dirname, 'document-worker-privileges.sql'),
  'utf8',
);

export async function assertDocumentWorkerRole(pool: Pick<Pool, 'query'>) {
  const identity = await pool.query<{
    login: string;
    schema: string;
    physical: boolean;
  }>(
    'SELECT session_user AS login,current_schema() AS schema,current_user=session_user AS physical',
  );
  const row = identity.rows[0];
  if (!row?.physical)
    throw new Error('Unsafe document worker database credential');
  const { rows } = await pool.query<{ safe: boolean }>(privileges, [
    row.login,
    row.schema,
  ]);
  if (!rows[0]?.safe)
    throw new Error('Unsafe document worker database credential');
}
