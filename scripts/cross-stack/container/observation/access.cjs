const assert = require('node:assert/strict');
async function openReadOnly(client, run) {
  // Prove ACL denial even when a session explicitly requests READ WRITE.
  await client.query('BEGIN READ WRITE');
  let denied;
  try {
    await client.query('UPDATE public.listings SET title=title WHERE false');
  } catch (error) {
    denied = error.code;
  }
  await client.query('ROLLBACK');
  assert.equal(
    denied,
    '42501',
    'database ACLs must deny DML independently of transaction settings',
  );
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  await client.query("SET LOCAL statement_timeout = '5s'");
  const identity = (
    await client.query(
      "SELECT current_database() db, current_user actor, current_setting('transaction_read_only') readonly, current_setting('transaction_isolation') isolation",
    )
  ).rows[0];
  assert.deepEqual(identity, {
    db: 'renyqo_e2e',
    actor: 'cross_stack_observer',
    readonly: 'on',
    isolation: 'repeatable read',
  });
  assert.deepEqual(
    (await client.query('SELECT run FROM cross_stack.run_identity')).rows,
    [{ run: run }],
  );
  const dangerous = await client.query(
    `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('public','cross_stack') AND c.relkind IN ('r','p','v') AND (has_table_privilege(c.oid,'INSERT') OR has_table_privilege(c.oid,'UPDATE') OR has_table_privilege(c.oid,'DELETE') OR has_table_privilege(c.oid,'TRUNCATE'))`,
  );
  assert.equal(
    dangerous.rowCount,
    0,
    'observer must have no effective DML grants',
  );
  const functions = await client.query(
    "SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN ('public','cross_stack') AND p.prosecdef AND has_function_privilege(p.oid,'EXECUTE')",
  );
  assert.equal(
    functions.rowCount,
    0,
    'observer must not execute privileged application functions',
  );
  return { identity, dmlDenied: denied };
}
module.exports = { openReadOnly };
