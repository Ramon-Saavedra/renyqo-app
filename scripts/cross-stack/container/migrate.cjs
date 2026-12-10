const { execFileSync } = require('node:child_process');
const { readdirSync, readFileSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { createRequire } = require('node:module');
const { Client } = createRequire('/app/package.json')('pg');
async function main() {
  for (const args of [
    ['--no-install', 'prisma', 'migrate', 'deploy'],
    ['--no-install', 'prisma', 'migrate', 'status'],
  ])
    execFileSync('npx', args, { stdio: 'inherit' });
  execFileSync(
    'npx',
    [
      '--no-install',
      'prisma',
      'migrate',
      'diff',
      '--from-config-datasource',
      '--to-schema',
      'prisma/schema.prisma',
      '--exit-code',
    ],
    { stdio: 'inherit' },
  );
  for (const script of [
    'provision-application-runtime.cjs',
    'provision-document-worker.cjs',
  ])
    execFileSync('node', [`scripts/${script}`], { stdio: 'inherit' });
  const expected = readdirSync('/app/prisma/migrations', {
    withFileTypes: true,
  })
    .filter((x) => x.isDirectory())
    .map((x) => ({
      name: x.name,
      checksum: createHash('sha256')
        .update(readFileSync(`/app/prisma/migrations/${x.name}/migration.sql`))
        .digest('hex'),
    }));
  const db = new Client({
    connectionString: process.env.MIGRATION_DATABASE_URL,
  });
  await db.connect();
  try {
    const { rows } = await db.query(
      'SELECT migration_name,checksum,finished_at,rolled_back_at FROM _prisma_migrations',
    );
    if (
      rows.length !== expected.length ||
      expected.some(
        (e) =>
          !rows.some(
            (r) =>
              r.migration_name === e.name &&
              r.checksum === e.checksum &&
              r.finished_at &&
              !r.rolled_back_at,
          ),
      )
    )
      throw new Error('MIGRATION_SOURCE_MISMATCH');
    console.log(
      JSON.stringify({
        signal: 'MIGRATIONS_AND_PROVISIONING_VERIFIED',
        sourceMigrations: expected.length,
      }),
    );
  } finally {
    await db.end();
  }
}
main().catch(() => {
  console.error('CROSS_MIGRATION_FAILED');
  process.exitCode = 1;
});
