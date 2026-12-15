// Static executable fixture. All variable values arrive as data, never JavaScript source.
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');

(async () => {
  const data = JSON.parse(process.env.E2E_SAFETY_PRISMA_FIXTURE);
  const root = process.cwd();
  if (
    path.basename(root).startsWith('renyqo-db-safety-') === false ||
    path.dirname(root) !== path.resolve(require('node:os').tmpdir())
  )
    throw new Error('Invalid fixture directory.');
  const marker = path.join(root, 'prisma-invoked.json');
  // Record launch before the independent DB guard, so unsafe parent launch still fails tests.
  fs.writeFileSync(
    marker,
    JSON.stringify({
      args: process.argv.slice(2),
      database: process.env.DATABASE_URL,
      migration: process.env.MIGRATION_DATABASE_URL,
    }),
  );
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  try {
    await client.connect();
    await client.query('SET default_transaction_read_only = on');
    const target = (
      await client.query(
        'SELECT pg_catalog.current_database() AS database, (pg_catalog.pg_control_system()).system_identifier::text AS cluster',
      )
    ).rows[0];
    if (target.database !== 'renyqo_e2e' || target.cluster !== data.cluster)
      throw new Error('Refusing non-disposable target.');
    const capability = await client.query(
      'SELECT nonce FROM public._e2e_safety_capability WHERE nonce = $1',
      [data.nonce],
    );
    if (capability.rowCount !== 1)
      throw new Error('Disposable capability missing.');
    await client.query('SET default_transaction_read_only = off');
    await client.query('DROP TABLE public.sentinel');
  } finally {
    await client.end();
  }
})().catch(() => {
  process.exitCode = 1;
});
