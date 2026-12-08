require('reflect-metadata');
const { Client, Pool } = require('pg');
const { HeadObjectCommand } = require('@aws-sdk/client-s3');
const { bucket } = require('./config.cjs');

async function verifyVersions(s3, rows) {
  let missing = 0;
  for (const row of rows) {
    if (row.bucket !== bucket || !row.version_id || row.version_id === 'null') {
      missing++;
      continue;
    }
    try {
      const head = await s3.send(
        new HeadObjectCommand({
          Bucket: row.bucket,
          Key: row.storage_key,
          VersionId: row.version_id,
          ExpectedBucketOwner: '123456789012',
        }),
      );
      if (
        head.VersionId !== row.version_id ||
        head.Metadata?.sha256 !== row.checksum ||
        head.Metadata?.['upload-attempt'] !== row.id ||
        head.ContentLength !== row.size ||
        head.ContentType !== row.mime_type ||
        head.ETag?.replaceAll('"', '') !== row.etag
      )
        missing++;
    } catch (error) {
      if (error.$metadata?.httpStatusCode !== 404) throw error;
      missing++;
    }
  }
  if (missing) throw new Error('DOCUMENT_DATA_UNRECOVERABLE');
  return rows.length;
}

async function consistency(s3, env = process.env) {
  const db = new Client({
    connectionString: env.MIGRATION_DATABASE_URL,
    connectionTimeoutMillis: 3000,
    query_timeout: 15000,
    statement_timeout: 12000,
  });
  try {
    await db.connect();
  } catch {
    await db.end();
    throw new Error('DATABASE_UNAVAILABLE');
  }
  try {
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    // Administrator is confined to this read-only audit process. Never passed to API/worker.
    await db.query('SET LOCAL row_security = off');
    const migrations = (
      await db.query(
        'SELECT count(*)::int AS n FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL',
      )
    ).rows[0].n;
    let count = 0;
    let after = '00000000-0000-0000-0000-000000000000';
    for (;;) {
      const { rows } = await db.query(
        `SELECT id,bucket,storage_key,version_id,checksum,size,mime_type,etag
        FROM application_document_files WHERE id > $1::uuid
        AND (version_id IS NOT NULL OR state = 'available') ORDER BY id LIMIT 100`,
        [after],
      );
      if (!rows.length) break;
      count += await verifyVersions(s3, rows);
      after = rows.at(-1).id;
    }
    await db.query('ROLLBACK');
    return { checkedVersions: count, migrations, dataConsistent: true };
  } finally {
    await db.end();
  }
}

async function roles() {
  const {
    assertDocumentWorkerRole,
  } = require('../../dist/application-documents/worker/document-worker-role');
  const { PrismaService } = require('../../dist/prisma/prisma.service');
  const worker = new Pool({
    connectionString: process.env.DOCUMENT_WORKER_DATABASE_URL,
    connectionTimeoutMillis: 3000,
    query_timeout: 15000,
  });
  const api = new PrismaService();
  try {
    await assertDocumentWorkerRole(worker);
    await api.onModuleInit();
  } catch {
    throw new Error('RUNTIME_ROLE_UNSAFE');
  } finally {
    await Promise.all([worker.end(), api.onModuleDestroy()]);
  }
}
module.exports = { consistency, verifyVersions, roles };
