import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client, S3ServiceException } from '@aws-sdk/client-s3';
import { Queue, QueueEvents, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { MongoClient, MongoParseError, MongoServerError, MongoServerSelectionError } from 'mongodb';

const timeout = 10_000;
const probes: { name: string; keys: string[]; run: (values: string[]) => Promise<void> }[] = [
  { name: 'Redis/BullMQ', keys: ['REDIS_URL'], run: ([url]) => redis(url) },
  { name: 'MongoDB', keys: ['MONGODB_URI'], run: ([uri]) => mongo(uri) },
  { name: 'Clerk', keys: ['CLERK_SECRET_KEY'], run: ([key]) => clerk(key) },
  {
    name: 'Backblaze B2',
    keys: ['B2_ENDPOINT', 'B2_REGION', 'B2_BUCKET', 'B2_KEY_ID', 'B2_APPLICATION_KEY'],
    run: ([endpoint, region, bucket, keyId, key]) => b2(endpoint, region, bucket, keyId, key),
  },
];

async function redis(url: string) {
  const name = `phase0-${randomUUID()}`;
  const connection = new Redis(url, { connectTimeout: timeout, maxRetriesPerRequest: 1, retryStrategy: () => null, commandTimeout: timeout });
  connection.on('error', () => {});
  const workerConnection = connection.duplicate({ maxRetriesPerRequest: null, commandTimeout: undefined });
  workerConnection.on('error', () => {});
  try {
    assert.equal(await connection.ping(), 'PONG');
    const queue = new Queue(name, { connection });
    const events = new QueueEvents(name, { connection: workerConnection });
    const worker = new Worker(name, async (job) => job.data.marker, { connection: workerConnection });
    queue.on('error', () => {});
    events.on('error', () => {});
    worker.on('error', () => {});
    try {
      const marker = randomUUID();
      const job = await queue.add('smoke', { marker });
      assert.equal(await job.waitUntilFinished(events, timeout), marker);
    } finally {
      await Promise.allSettled([worker.close(true), events.close()]);
      try {
        await queue.obliterate({ force: true });
      } finally {
        await queue.close();
      }
    }
  } finally {
    workerConnection.disconnect();
    connection.disconnect();
  }
}

async function mongo(uri: string) {
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: timeout, connectTimeoutMS: timeout, socketTimeoutMS: timeout });
  try {
    await client.db('admin').command({ ping: 1 });
  } finally {
    await client.close();
  }
}

async function clerk(secretKey: string) {
  const response = await fetch('https://api.clerk.com/v1/instance', {
    headers: { Authorization: `Bearer ${secretKey}` },
    signal: AbortSignal.timeout(timeout),
    redirect: 'error',
  });
  await response.body?.cancel();
  if (!response.ok) throw new Error(`Clerk HTTP ${response.status}`);
}

async function b2(endpoint: string, region: string, Bucket: string, accessKeyId: string, secretAccessKey: string) {
  const origin = URL.parse(endpoint.includes('://') ? endpoint : `https://${endpoint}`);
  if (!origin || origin.protocol !== 'https:' || !/^s3\.[a-z0-9-]+\.backblazeb2\.com$/.test(origin.hostname)) {
    throw new ProbeError('B2_ENDPOINT must be the HTTPS S3 endpoint, e.g. https://s3.us-west-004.backblazeb2.com.');
  }
  if (origin.hostname.split('.')[1] !== region) throw new ProbeError('B2_REGION must match the region in B2_ENDPOINT.');
  const client = new S3Client({
    endpoint: origin.origin,
    region,
    credentials: { accessKeyId, secretAccessKey },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    maxAttempts: 1,
  });
  const Key = `phase0/${randomUUID()}.txt`;
  const Body = 'Synthetic ViralLens infrastructure check';
  const request = { Bucket, Key };
  const options = () => ({ abortSignal: AbortSignal.timeout(timeout) });
  try {
    const uploaded = await client.send(new PutObjectCommand({ ...request, Body, ContentType: 'text/plain' }), options());
    assert(uploaded.VersionId, 'B2 did not return a version ID');
    const version = { ...request, VersionId: uploaded.VersionId };
    try {
      const retrieved = await client.send(new GetObjectCommand(version), options());
      assert.equal(await retrieved.Body?.transformToString(), Body);
    } finally {
      await client.send(new DeleteObjectCommand(version), options());
    }
    await assert.rejects(client.send(new HeadObjectCommand(version), options()),
      (error) => error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404);
  } catch (error) {
    console.error(`B2 probe object for cleanup review: ${Key}`);
    throw error;
  } finally {
    client.destroy();
  }
}

class ProbeError extends Error {}

function describeFailure(error: unknown) {
  if (error instanceof ProbeError) return error.message;
  if (error instanceof MongoParseError) return 'Invalid MongoDB connection string or options.';
  if (error instanceof MongoServerSelectionError) return 'Could not reach an eligible MongoDB server. Check Atlas network access and cluster availability.';
  if (error instanceof MongoServerError) return `MongoDB rejected the request (code ${error.code}).`;
  if (error instanceof Error && 'code' in error && ['ENOTFOUND', 'ENODATA', 'ECONNREFUSED', 'ETIMEOUT', 'ETIMEDOUT'].includes(String(error.code))) {
    return `Connection failed (${error.code}).`;
  }
  if (error instanceof S3ServiceException) return `B2 rejected the request (HTTP ${error.$metadata.httpStatusCode ?? 'unknown'}).`;
  return 'Check credentials, connectivity, and required permissions.';
}

const requested = process.argv[2]?.toLowerCase();
const selected = requested ? probes.filter((probe) => probe.name.toLowerCase().startsWith(requested)) : probes;
if (!selected.length) {
  console.error('Choose redis, mongo, clerk, or backblaze.');
  process.exitCode = 1;
}

for (const probe of selected) {
  const values = probe.keys.map((key) => process.env[key]?.trim() ?? '');
  const missing = probe.keys.filter((_, index) => !values[index]);
  if (missing.length) {
    console.error(`SKIP ${probe.name} (set ${missing.join(', ')})`);
    process.exitCode = 1;
    continue;
  }
  try {
    const started = performance.now();
    await probe.run(values);
    console.log(`PASS ${probe.name} (${Math.round(performance.now() - started)} ms)`);
  } catch (error) {
    console.error(`FAIL ${probe.name}. ${describeFailure(error)}`);
    process.exitCode = 1;
  }
}
