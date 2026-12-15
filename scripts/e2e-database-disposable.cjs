// Test-only Docker provenance. Never infer disposability from a database URL or login name.
const { execFileSync } = require('node:child_process');

function assertContainerId(containerId) {
  if (!/^[a-f0-9]{64}$/.test(containerId ?? ''))
    throw new Error('An explicit disposable container ID is required.');
}

function validateDisposableContainer(
  containerId,
  container,
  env = process.env,
) {
  assertContainerId(containerId);
  const ci =
    env.GITHUB_ACTIONS === 'true' &&
    env.GITHUB_JOB === 'e2e-shards' &&
    env.E2E_SAFETY_CI_SERVICE_ID === containerId;
  const compose = container.Config.Labels?.['com.docker.compose.project'];
  const local =
    container.Config.Labels?.['io.renyqo.purpose'] === 'e2e-database-safety' &&
    Object.hasOwn(container.HostConfig.Tmpfs ?? {}, '/var/lib/postgresql/data');
  const age = Date.now() - Date.parse(container.Created);
  if (
    container.Id !== containerId ||
    !container.State.Running ||
    compose ||
    !Number.isFinite(age) ||
    age < 0 ||
    (ci && age > 30 * 60_000) ||
    /^\/(renyqo-app-e2e-db-1|renyqo-runtime-db-1)$/.test(container.Name) ||
    (!local && !ci) ||
    container.Mounts.some(
      (mount) =>
        mount.Type === 'bind' ||
        (mount.Type === 'volume' &&
          (!ci || !/^[a-f0-9]{64}$/.test(mount.Name))),
    )
  )
    throw new Error('Refusing a persistent or unowned PostgreSQL container.');
  const user = container.Config.Env.find((value) =>
    value.startsWith('POSTGRES_USER='),
  )?.slice('POSTGRES_USER='.length);
  if (!user || !/^[a-zA-Z0-9_]+$/.test(user))
    throw new Error('Unexpected disposable administrator.');
  return user;
}

function disposableIdentity(containerId, env = process.env) {
  assertContainerId(containerId);
  const [container] = JSON.parse(
    execFileSync('docker', ['inspect', containerId], {
      encoding: 'utf8',
      windowsHide: true,
    }),
  );
  const user = validateDisposableContainer(containerId, container, env);
  const identity = JSON.parse(
    execFileSync(
      'docker',
      [
        'exec',
        containerId,
        'psql',
        '-X',
        '-U',
        user,
        '-d',
        'renyqo_e2e',
        '-At',
        '-v',
        'ON_ERROR_STOP=1',
        '-c',
        "SELECT json_build_object('database',pg_catalog.current_database(),'cluster',(pg_catalog.pg_control_system()).system_identifier::text,'user',current_user)",
      ],
      { encoding: 'utf8', windowsHide: true },
    ),
  );
  return { ...identity, containerId };
}

async function assertDisposableConnection(
  client,
  expected,
  requireEmpty = false,
) {
  await client.query('SET default_transaction_read_only = on');
  const actual = (
    await client.query(
      'SELECT pg_catalog.current_database() AS database, (pg_catalog.pg_control_system()).system_identifier::text AS cluster, current_user AS "user"',
    )
  ).rows[0];
  if (
    actual.cluster !== expected.cluster ||
    actual.database !== 'renyqo_e2e' ||
    actual.user !== expected.user
  )
    throw new Error(
      'Disposable connection identity mismatch; no mutations permitted.',
    );
  if (requireEmpty) {
    const result = await client.query(
      "SELECT (SELECT count(*) FROM pg_catalog.pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema')) + (SELECT count(*) FROM pg_catalog.pg_namespace WHERE nspname NOT LIKE 'pg_%' AND nspname NOT IN ('public','information_schema')) AS objects",
    );
    if (Number(result.rows[0].objects) !== 0)
      throw new Error(
        'Disposable safety tests require a fresh empty database.',
      );
  }
  return actual;
}

module.exports = {
  disposableIdentity,
  assertDisposableConnection,
  validateDisposableContainer,
};
