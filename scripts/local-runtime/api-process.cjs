// This process receives only the API profile, before Node initializes TLS trust.
const { diagnostic } = require('./config.cjs');

async function check() {
  const {
    S3Client,
    GetBucketVersioningCommand,
  } = require('@aws-sdk/client-s3');
  const { Client } = require('pg');
  const s3 = new S3Client({
    region: process.env.AWS_REGION,
    maxAttempts: 1,
    requestHandler: { connectionTimeout: 3000, requestTimeout: 5000 },
  });
  const db = new Client({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 3000,
    query_timeout: 5000,
  });
  try {
    const bucket = await s3.send(
      new GetBucketVersioningCommand({
        Bucket: process.env.DOCUMENTS_S3_BUCKET,
        ExpectedBucketOwner: process.env.DOCUMENTS_AWS_ACCOUNT_ID,
      }),
    );
    if (bucket.Status !== 'Enabled')
      throw new Error('BUCKET_VERSIONING_INCOMPATIBLE');
    await db.connect();
    const { rows } = await db.query(`SELECT NOT (rolsuper OR rolbypassrls
      OR rolcreaterole OR rolcreatedb OR rolreplication)
      AND NOT pg_has_role(current_user, 'renyqo_document_worker', 'MEMBER')
      AND NOT pg_has_role(current_user, datdba, 'MEMBER') AS safe
      FROM pg_roles CROSS JOIN pg_database
      WHERE rolname=current_user AND datname=current_database()`);
    if (!rows[0]?.safe) throw new Error('RUNTIME_ROLE_UNSAFE');
  } finally {
    s3.destroy();
    await db.end();
  }
}

if (process.argv[2] === '--check') {
  void check().catch((error) => {
    console.error(
      `API preflight failed: ${diagnostic(error)}. Check the development profile, CA, storage endpoint and restricted database login; run npm run local:runtime -- health development.`,
    );
    process.exitCode = 1;
  });
} else {
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    // Nest's shutdown hooks handle connections before terminating on either OS.
    if (process.listenerCount('SIGTERM')) process.emit('SIGTERM');
    else process.exit(0);
  };
  process.on('message', (message) => {
    if (message === 'shutdown') stop();
  });
  process.on('disconnect', stop);
  require(
    process.argv[2] ||
      require('node:path').resolve(__dirname, '../../dist/main.js'),
  );
}
