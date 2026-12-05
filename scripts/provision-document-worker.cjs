const { Client } = require('pg');
const { reportProvisionFailure } = require('./provision-failure.cjs');

const identifier = (value) => '"' + value.replaceAll('"', '""') + '"';
const literal = (value) => "'" + value.replaceAll("'", "''") + "'";

async function provision() {
  const admin = new URL(process.env.MIGRATION_DATABASE_URL);
  const runtime = new URL(process.env.DOCUMENT_WORKER_DATABASE_URL);
  const login = decodeURIComponent(runtime.username);
  const schema = runtime.searchParams.get('schema') || 'public';
  if (
    !['postgres:', 'postgresql:'].includes(admin.protocol) ||
    !['postgres:', 'postgresql:'].includes(runtime.protocol) ||
    admin.host !== runtime.host ||
    admin.pathname !== runtime.pathname ||
    login === decodeURIComponent(admin.username) ||
    !login ||
    !runtime.password
  )
    throw new Error(
      'Dedicated worker credential for the migration database required',
    );

  const db = new Client({ connectionString: admin.toString() });
  await db.connect();
  try {
    await db.query('BEGIN');
    await db.query('SET LOCAL standard_conforming_strings = on');
    const existing = await db.query('SELECT FROM pg_roles WHERE rolname=$1', [
      login,
    ]);
    if (!existing.rowCount) {
      await db.query(`CREATE ROLE ${identifier(login)} LOGIN INHERIT NOSUPERUSER
        NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION`);
    }
    const { rows } = await db.query(
      `
      SELECT r.rolcanlogin AND r.rolinherit AND NOT (r.rolsuper OR r.rolbypassrls
        OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication)
      AND NOT EXISTS (
        SELECT FROM pg_roles parent WHERE parent.oid <> r.oid
          AND parent.rolname <> 'renyqo_document_worker'
          AND pg_has_role(r.oid, parent.oid, 'MEMBER')
      )
      AND NOT EXISTS (SELECT FROM pg_auth_members edge
        WHERE edge.member = r.oid AND edge.admin_option)
      AS safe FROM pg_roles r WHERE r.rolname = $1
    `,
      [login],
    );
    if (!rows[0]?.safe) throw new Error('Unsafe existing worker login');
    await db.query(`GRANT renyqo_document_worker TO ${identifier(login)}`);
    await db.query(
      `ALTER ROLE ${identifier(login)} PASSWORD ${literal(decodeURIComponent(runtime.password))}`,
    );
    await db.query(`ALTER ROLE ${identifier(login)} IN DATABASE ${identifier(decodeURIComponent(runtime.pathname.slice(1)))}
      SET search_path TO ${identifier(schema)}`);
    await db.query(
      `GRANT CONNECT ON DATABASE ${identifier(decodeURIComponent(runtime.pathname.slice(1)))} TO ${identifier(login)}`,
    );
    const check = await db.query(
      require('node:fs').readFileSync(require('node:path').join(__dirname, '../src/application-documents/worker/document-worker-privileges.sql'), 'utf8'),
      [login, schema],
    );
    if (!check.rows[0]?.safe)
      throw new Error('Unsafe existing worker object privileges');
    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    await db.end();
  }
}

provision().catch((error) => {
  reportProvisionFailure('worker', error);
});
