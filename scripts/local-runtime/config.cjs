const fs = require('node:fs');
const https = require('node:https');
const { X509Certificate } = require('node:crypto');
const { S3Client } = require('@aws-sdk/client-s3');
const { SQSClient } = require('@aws-sdk/client-sqs');

const region = 'eu-central-1';
const account = '123456789012';
const bucket = 'renyqo-local-documents';
const queue = 'renyqo-local-document-scan';
const queueArn = `arn:aws:sqs:${region}:${account}:${queue}`;

function settings(env = process.env, service = 'sqs') {
  const persistent = env.LOCAL_STORAGE_PROVIDER === 'seaweedfs';
  const endpoint = new URL(
    (persistent && service === 's3'
      ? env.LOCAL_S3_ENDPOINT
      : env.LOCAL_AWS_ENDPOINT) || '',
  );
  const credentialsSafe = persistent
    ? /^renyqo-local-[a-f0-9]{16}$/.test(env.AWS_ACCESS_KEY_ID || '') &&
      /^[a-f0-9]{64}$/.test(env.AWS_SECRET_ACCESS_KEY || '')
    : env.AWS_ACCESS_KEY_ID === 'renyqo-local-only' &&
      env.AWS_SECRET_ACCESS_KEY === 'renyqo-local-only';
  if (
    env.LOCAL_RUNTIME !== 'renyqo-moto' ||
    endpoint.protocol !== 'https:' ||
    ![
      '127.0.0.1',
      service === 's3' && persistent ? 'storage' : 'moto',
    ].includes(endpoint.hostname) ||
    endpoint.username ||
    endpoint.password ||
    endpoint.pathname !== '/' ||
    endpoint.search ||
    endpoint.hash ||
    !credentialsSafe ||
    env.AWS_REGION !== region ||
    env.DOCUMENTS_AWS_ACCOUNT_ID !== account ||
    env.DOCUMENTS_S3_BUCKET !== bucket ||
    env.DOCUMENTS_SCAN_QUEUE_URL !==
      `https://sqs.${region}.amazonaws.com/${account}/${queue}` ||
    env.DOCUMENTS_GUARDDUTY_PLAN_ARN !==
      `arn:aws:guardduty:${region}:${account}:malware-protection-plan/local` ||
    env.AWS_ENDPOINT_URL_S3 !== 'https://s3.eu-central-1.amazonaws.com' ||
    env.AWS_ENDPOINT_URL_SQS !== 'https://moto' ||
    env.NODE_TLS_REJECT_UNAUTHORIZED === '0'
  )
    throw new Error('LOCAL_CONFIGURATION_INCOMPATIBLE');
  const ca = fs.readFileSync(env.NODE_EXTRA_CA_CERTS);
  if (!new X509Certificate(ca).ca) throw new Error('LOCAL_CA_REQUIRED');
  return {
    endpoint: endpoint.toString(),
    region,
    maxAttempts: 1,
    credentials: {
      accessKeyId: env.AWS_ACCESS_KEY_ID,
      secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
    },
    requestHandler: {
      httpsAgent: new https.Agent({ ca, rejectUnauthorized: true }),
      connectionTimeout: 2000,
      requestTimeout: 4000,
      throwOnRequestTimeout: true,
    },
  };
}

function clients(env) {
  return {
    s3: new S3Client({ ...settings(env, 's3'), forcePathStyle: true }),
    sqs: new SQSClient({
      ...settings(env, 'sqs'),
      useQueueUrlAsEndpoint: false,
    }),
  };
}

// Only known codes are exposed; arbitrary upstream text can contain secrets.
function diagnostic(error) {
  const codes = [
    error?.name,
    error?.code,
    error?.Code,
    error?.cause?.code,
    error?.message,
  ];
  const known = [
    'NoSuchBucket',
    'NoSuchKey',
    'NoSuchVersion',
    'NotFound',
    'QueueDoesNotExist',
    'AWS.SimpleQueueService.NonExistentQueue',
    'AccessDenied',
    'AccessDeniedException',
    'InvalidClientTokenId',
    'CredentialsProviderError',
    'ECONNREFUSED',
    'ECONNRESET',
    'EPROTO',
    'ENOTFOUND',
    'ETIMEDOUT',
    'TimeoutError',
    'ERR_TLS_CERT_ALTNAME_INVALID',
    'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
    'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
    'SELF_SIGNED_CERT_IN_CHAIN',
    'CERT_HAS_EXPIRED',
    'DEPTH_ZERO_SELF_SIGNED_CERT',
    'LOCAL_CONFIGURATION_INCOMPATIBLE',
    'LOCAL_CA_REQUIRED',
    'LOCAL_MOTO_IDENTITY_REQUIRED',
    'BUCKET_VERSIONING_INCOMPATIBLE',
    'BUCKET_REGION_INCOMPATIBLE',
    'QUEUE_CONFIGURATION_INCOMPATIBLE',
    'DOCUMENT_DATA_UNRECOVERABLE',
    'DATABASE_UNAVAILABLE',
    'RUNTIME_ROLE_UNSAFE',
    'API_CONFIGURATION_INVALID',
    'DATABASE_VOLUME_ALREADY_IN_USE',
  ];
  return (
    known.find((code) => codes.includes(code)) || 'INFRASTRUCTURE_UNAVAILABLE'
  );
}
module.exports = {
  region,
  account,
  bucket,
  queue,
  queueArn,
  settings,
  clients,
  diagnostic,
};
