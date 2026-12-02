import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { Pool } from 'pg';
import { AuditDocumentFixture } from './audit-document.fixture';
import { assertDocumentWorkerRole } from '../src/application-documents/worker/document-worker-role';
import { assertDocumentApiRole } from '../src/application-documents/document-api-role';
import { assertApplicationRuntime } from '../src/provider-tenancy/application-runtime-verifier';

jest.setTimeout(60000);
describe('Worker effective privileges across application schemas', () => {
  const f = new AuditDocumentFixture();
  const schema = `worker_priv_${randomUUID().replaceAll('-', '')}`;
  let pool: Pool;
  let owner: string;
  beforeAll(async () => {
    await f.start(1);
    pool = new Pool({ connectionString: f.worker.url, max: 1 });
    owner = (
      await f.db.pool.query<{ name: string }>('SELECT current_user AS name')
    ).rows[0].name;
    await f.db.pool.query(`CREATE SCHEMA "${schema}";
      CREATE TABLE "${schema}".private_rows(id integer);
      CREATE SEQUENCE "${schema}".private_counter;
      CREATE TYPE "${schema}".private_enum AS ENUM('a');
      CREATE FUNCTION "${schema}".private_fn() RETURNS integer LANGUAGE sql SECURITY DEFINER AS $$SELECT 1$$;
      CREATE PROCEDURE "${schema}".private_procedure() LANGUAGE plpgsql AS $$BEGIN NULL;END$$;
      REVOKE ALL ON FUNCTION "${schema}".private_fn() FROM PUBLIC;
      REVOKE ALL ON PROCEDURE "${schema}".private_procedure() FROM PUBLIC`);
  });
  afterAll(async () => {
    await pool?.end();
    try {
      await f.db.pool?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally {
      await f.stop();
    }
  });
  async function denied(grant: string, revoke: string) {
    await f.db.pool.query(grant);
    try {
      await expect(assertDocumentWorkerRole(pool)).rejects.toThrow('Unsafe');
      expect(() =>
        execFileSync(
          process.execPath,
          ['scripts/provision-document-worker.cjs'],
          {
            env: {
              ...process.env,
              MIGRATION_DATABASE_URL: process.env['E2E_DATABASE_URL'],
              DOCUMENT_WORKER_DATABASE_URL: f.worker.url,
            },
            stdio: 'pipe',
          },
        ),
      ).toThrow();
    } finally {
      await f.db.pool.query(revoke);
    }
    await expect(assertDocumentWorkerRole(pool)).resolves.toBeUndefined();
  }
  it('accepts ordinary PostgreSQL system reads without business-table authority', async () => {
    await expect(assertDocumentWorkerRole(pool)).resolves.toBeUndefined();
    expect(
      (await pool.query('SELECT current_database(),clock_timestamp()'))
        .rowCount,
    ).toBe(1);
  });
  it.each(['SELECT', 'UPDATE', 'USAGE'])(
    'rejects sequence %s outside the selected schema',
    async (privilege) => {
      await denied(
        `GRANT ${privilege} ON SEQUENCE "${schema}".private_counter TO "${f.worker.login}"`,
        `REVOKE ${privilege} ON SEQUENCE "${schema}".private_counter FROM "${f.worker.login}"`,
      );
    },
  );
  it('rejects table and column privileges outside the selected schema', async () => {
    for (const privilege of ['SELECT', 'UPDATE(id)'])
      await denied(
        `GRANT ${privilege} ON "${schema}".private_rows TO "${f.worker.login}"`,
        `REVOKE ${privilege} ON "${schema}".private_rows FROM "${f.worker.login}"`,
      );
  });
  it('rejects function and procedure EXECUTE, including PUBLIC grants', async () => {
    for (const routine of [
      'FUNCTION private_fn',
      'PROCEDURE private_procedure',
    ]) {
      const [kind, name] = routine.split(' ');
      for (const grantee of [`"${f.worker.login}"`, 'PUBLIC'])
        await denied(
          `GRANT EXECUTE ON ${kind} "${schema}".${name}() TO ${grantee}`,
          `REVOKE EXECUTE ON ${kind} "${schema}".${name}() FROM ${grantee}`,
        );
    }
  });
  it('rejects schema CREATE and persistent object ownership', async () => {
    await denied(
      `GRANT CREATE ON SCHEMA "${schema}" TO "${f.worker.login}"`,
      `REVOKE CREATE ON SCHEMA "${schema}" FROM "${f.worker.login}"`,
    );
    for (const object of [
      'TABLE private_rows',
      'SEQUENCE private_counter',
      'TYPE private_enum',
      'FUNCTION private_fn()',
      'PROCEDURE private_procedure()',
      'SCHEMA',
    ]) {
      const [kind, name] = object.split(' ');
      const reference =
        kind === 'SCHEMA' ? `"${schema}"` : `"${schema}".${name}`;
      await denied(
        `ALTER ${kind} ${reference} OWNER TO "${f.worker.login}"`,
        `ALTER ${kind} ${reference} OWNER TO "${owner.replaceAll('"', '""')}"`,
      );
    }
  });
  it('rejects membership even when NOINHERIT requires SET ROLE to use it', async () => {
    const role = `worker_extra_${randomUUID().replaceAll('-', '')}`;
    await f.db.pool.query(
      `CREATE ROLE "${role}" NOLOGIN; GRANT "${role}" TO "${f.worker.login}" WITH INHERIT FALSE`,
    );
    try {
      await expect(assertDocumentWorkerRole(pool)).rejects.toThrow('Unsafe');
      const c = await pool.connect();
      try {
        await c.query(`SET ROLE "${role}"`);
        expect(
          (await c.query<{ name: string }>('SELECT current_user AS name'))
            .rows[0].name,
        ).toBe(role);
      } finally {
        await c.query('RESET ROLE');
        c.release();
      }
    } finally {
      await f.db.pool.query(
        `REVOKE "${role}" FROM "${f.worker.login}";DROP ROLE "${role}"`,
      );
    }
  });
  it('rejects API membership delegation authority at startup and provisioning', async () => {
    await f.db.pool.query(
      `GRANT renyqo_application_runtime TO "${f.db.applicationLogin}" WITH ADMIN OPTION`,
    );
    try {
      await expect(
        assertApplicationRuntime(f.db.applicationRuntime),
      ).rejects.toThrow();
      expect(() =>
        execFileSync(
          process.execPath,
          ['scripts/provision-application-runtime.cjs'],
          {
            env: {
              ...process.env,
              MIGRATION_DATABASE_URL: process.env['E2E_DATABASE_URL'],
              APPLICATION_DATABASE_URL: f.db.applicationUrl,
            },
            stdio: 'pipe',
          },
        ),
      ).toThrow();
    } finally {
      await f.db.pool.query(
        `REVOKE ADMIN OPTION FOR renyqo_application_runtime FROM "${f.db.applicationLogin}"`,
      );
    }
    await expect(
      assertApplicationRuntime(f.db.applicationRuntime),
    ).resolves.toBeUndefined();
  });
  it('rejects API access through a private-table column grant', async () => {
    await f.db.pool.query(
      `GRANT SELECT(id) ON audit_document_effects TO "${f.db.applicationLogin}"`,
    );
    try {
      await expect(
        assertDocumentApiRole(f.db.applicationRuntime),
      ).rejects.toThrow('Unsafe');
    } finally {
      await f.db.pool.query(
        `REVOKE SELECT(id) ON audit_document_effects FROM "${f.db.applicationLogin}"`,
      );
    }
    await expect(
      assertDocumentApiRole(f.db.applicationRuntime),
    ).resolves.toBeUndefined();
  });
});
