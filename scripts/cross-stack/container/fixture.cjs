// Provision accounts only. No application, viewing, document or rental journey shortcuts.
require('/app/node_modules/reflect-metadata');
const { createRequire } = require('node:module');
const deps = createRequire('/app/package.json');
const { PrismaClient } = deps('./dist/generated/prisma/client');
const { PrismaPg } = deps('@prisma/adapter-pg');
const { Pool } = deps('pg');
const bcrypt = deps('bcrypt');
const { randomBytes, randomUUID } = require('node:crypto');
const fs = require('node:fs');
async function main() {
  const url = new URL(process.env.MIGRATION_DATABASE_URL);
  if (url.hostname !== 'db' || url.pathname !== '/renyqo_e2e')
    throw new Error('FIXTURE_DATABASE_REFUSED');
  const pool = new Pool({ connectionString: url.toString() });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  try {
    if (fs.existsSync('/fixture/account.json')) {
      if (
        process.env.CROSS_SUITE !== 'infrastructure' &&
        !fs.existsSync('/fixture/actors.json')
      )
        await require('./rental-fixtures.cjs').provision(prisma, pool, deps);
      const previous = JSON.parse(fs.readFileSync('/fixture/account.json'));
      const user = await prisma.user.findUnique({
        where: { email: previous.email },
      });
      if (
        !user ||
        !(await bcrypt.compare(previous.password, user.passwordHash))
      )
        throw new Error('FIXTURE_REUSE_REFUSED');
      console.log('SYNTHETIC_ACCOUNT_VERIFIED');
      return;
    }
    const password = randomBytes(24).toString('hex');
    const email = `${randomUUID()}@cross-stack.invalid`;
    await prisma.user.create({
      data: {
        email,
        name: 'Cross Stack Applicant',
        passwordHash: await bcrypt.hash(password, 12),
        role: 'APPLICANT',
        acceptedTermsAt: new Date(),
        acceptedPrivacyAt: new Date(),
      },
    });
    fs.writeFileSync(
      '/fixture/account.json',
      JSON.stringify({ email, password }),
      { mode: 0o600, flag: 'wx' },
    );
    if (process.env.CROSS_SUITE !== 'infrastructure')
      await require('./rental-fixtures.cjs').provision(prisma, pool, deps);
    console.log('SYNTHETIC_ACCOUNT_PROVISIONED');
  } finally {
    await prisma.$disconnect();
    await pool.end();
  }
}
main().catch((error) => {
  fs.writeFileSync(
    '/fixture/failure.json',
    JSON.stringify(
      { code: error.code, name: error.name, message: error.message },
      null,
      2,
    ),
    { mode: 0o600 },
  );
  console.error('CROSS_FIXTURE_FAILED');
  process.exitCode = 1;
});
