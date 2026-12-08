const assert = require('node:assert/strict');
const c = require('./context.cjs');
if (!process.argv.includes('--discard-synthetic-data'))
  throw new Error('Explicit synthetic database reset required');
assert.equal(c.config.LOCAL_DB_NAME, 'renyqo_e2e');
const name = `${c.config.LOCAL_PROJECT}-db-1`;
const [db] = JSON.parse(c.docker(['inspect', name]));
assert.equal(db.Config.Labels['io.renyqo.run'], c.config.LOCAL_PROJECT);
assert.equal(db.Config.Labels['io.renyqo.disposable'], 'true');
assert(db.Mounts.some((m) => m.Name === `${c.config.LOCAL_PROJECT}-data`));
const active = c
  .docker([
    'ps',
    '-q',
    '--filter',
    `label=io.renyqo.run=${c.config.LOCAL_PROJECT}`,
  ])
  .split('\n')
  .filter(Boolean);
for (const id of active) {
  const [item] = JSON.parse(c.docker(['inspect', id]));
  assert(
    ['db', 'moto', 'storage', 'migration'].includes(
      item.Config.Labels['com.docker.compose.service'],
    ),
    'Stop all application/test consumers before resetting fixtures',
  );
}
const sql = (database, query) =>
  c.docker([
    'exec',
    name,
    'psql',
    '-X',
    '-v',
    'ON_ERROR_STOP=1',
    '-U',
    c.config.LOCAL_DB_USER,
    '-d',
    database,
    '-Atc',
    query,
  ]);
const stale = sql(
  'renyqo_e2e',
  "SELECT n.nspname,count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname LIKE 'workspace_%' AND has_function_privilege('renyqo_documents',p.oid,'EXECUTE') AND p.prorettype NOT IN ('trigger'::regtype,'event_trigger'::regtype) AND p.proname NOT IN ('document_worker_files','finalize_document_worker_file','document_worker_file_snapshot') GROUP BY n.nspname",
);
c.fs.writeFileSync(
  c.path.join(
    c.directory,
    `aborted-schema-privilege-evidence-${Date.now()}.log`,
  ),
  stale,
);
sql('postgres', 'DROP DATABASE renyqo_e2e WITH (FORCE)');
sql('postgres', 'CREATE DATABASE renyqo_e2e');
const resetPath = c.path.join(c.directory, 'synthetic-database-reset.json');
const previous = c.fs.existsSync(resetPath)
  ? JSON.parse(c.fs.readFileSync(resetPath))
  : [];
const history = Array.isArray(previous) ? previous : [previous];
history.push({
  container: db.Id,
  volume: c.config.LOCAL_DB_VOLUME,
  database: 'renyqo_e2e',
  reason:
    'Aborted Jest left incomplete fixture schemas; security assertions retained',
  protectedResourcesTouched: false,
  at: new Date().toISOString(),
});
c.save('synthetic-database-reset', history);
console.log(
  'Only the disposable application database recreated; cluster, sentinel database and volumes retained.',
);
