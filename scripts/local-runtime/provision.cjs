const https = require('node:https');
const s3api = require('@aws-sdk/client-s3');
const sqsapi = require('@aws-sdk/client-sqs');
const {
  bucket,
  region,
  account,
  queue,
  queueArn,
  settings,
} = require('./config.cjs');

async function identity(env = process.env) {
  const config = settings(env);
  await new Promise((resolve, reject) => {
    const request = https.get(
      new URL('/moto-api/', config.endpoint),
      {
        agent: config.requestHandler.httpsAgent,
        timeout: 3000,
      },
      (response) => {
        let body = '';
        response.on('data', (chunk) => {
          if (body.length < 65536) body += chunk;
        });
        response.on('end', () =>
          response.statusCode === 200 && /moto/i.test(body)
            ? resolve()
            : reject(new Error('LOCAL_MOTO_IDENTITY_REQUIRED')),
        );
      },
    );
    request.on('timeout', () => request.destroy(new Error('ETIMEDOUT')));
    request.on('error', reject);
  });
}

async function provision({ s3, sqs }, create = false, env = process.env) {
  await identity(env);
  try {
    await s3.send(
      new s3api.HeadBucketCommand({
        Bucket: bucket,
        ExpectedBucketOwner: account,
      }),
    );
  } catch (error) {
    if (!create || error.$metadata?.httpStatusCode !== 404) throw error;
    await s3.send(
      new s3api.CreateBucketCommand({
        Bucket: bucket,
        CreateBucketConfiguration: { LocationConstraint: region },
      }),
    );
    await s3.send(
      new s3api.PutBucketVersioningCommand({
        Bucket: bucket,
        VersioningConfiguration: { Status: 'Enabled' },
      }),
    );
    if (env.LOCAL_STORAGE_PROVIDER === 'seaweedfs')
      await s3.send(
        new s3api.PutBucketTaggingCommand({
          Bucket: bucket,
          Tagging: { TagSet: [{ Key: 'renyqo-local-region', Value: region }] },
        }),
      );
  }
  const location = await s3.send(
    new s3api.GetBucketLocationCommand({ Bucket: bucket }),
  );
  if (env.LOCAL_STORAGE_PROVIDER === 'seaweedfs') {
    // SeaweedFS has no AWS region namespace; verify the signed bucket's owner and
    // explicit local region marker instead. Production assertions are unchanged.
    if (location.LocationConstraint)
      throw new Error('BUCKET_REGION_INCOMPATIBLE');
    const acl = await s3.send(
      new s3api.GetBucketAclCommand({ Bucket: bucket }),
    );
    const tags = await s3.send(
      new s3api.GetBucketTaggingCommand({ Bucket: bucket }),
    );
    if (
      acl.Owner?.ID !== account ||
      !tags.TagSet?.some(
        (tag) => tag.Key === 'renyqo-local-region' && tag.Value === region,
      )
    )
      throw new Error('BUCKET_REGION_INCOMPATIBLE');
  } else if (location.LocationConstraint !== region)
    throw new Error('BUCKET_REGION_INCOMPATIBLE');
  const version = await s3.send(
    new s3api.GetBucketVersioningCommand({ Bucket: bucket }),
  );
  if (version.Status !== 'Enabled')
    throw new Error('BUCKET_VERSIONING_INCOMPATIBLE');
  let url;
  try {
    url = (
      await sqs.send(
        new sqsapi.GetQueueUrlCommand({
          QueueName: queue,
          QueueOwnerAWSAccountId: account,
        }),
      )
    ).QueueUrl;
  } catch (error) {
    if (
      !create ||
      ![
        'QueueDoesNotExist',
        'AWS.SimpleQueueService.NonExistentQueue',
      ].includes(error.name)
    )
      throw error;
    url = (
      await sqs.send(
        new sqsapi.CreateQueueCommand({
          QueueName: queue,
          Attributes: {
            VisibilityTimeout: '180',
            ReceiveMessageWaitTimeSeconds: '20',
          },
        }),
      )
    ).QueueUrl;
  }
  const parsed = new URL(url);
  if (parsed.pathname !== `/${account}/${queue}`)
    throw new Error('QUEUE_CONFIGURATION_INCOMPATIBLE');
  const { Attributes: attrs } = await sqs.send(
    new sqsapi.GetQueueAttributesCommand({
      QueueUrl: url,
      AttributeNames: [
        'QueueArn',
        'VisibilityTimeout',
        'ReceiveMessageWaitTimeSeconds',
      ],
    }),
  );
  if (
    attrs?.QueueArn !== queueArn ||
    attrs.VisibilityTimeout !== '180' ||
    attrs.ReceiveMessageWaitTimeSeconds !== '20'
  )
    throw new Error('QUEUE_CONFIGURATION_INCOMPATIBLE');
  return url;
}
module.exports = { identity, provision };
