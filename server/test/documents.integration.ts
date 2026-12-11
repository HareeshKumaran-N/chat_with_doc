import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { createDocumentsService } from '../src/documents/service.ts';
import type { DocumentQueue } from '../src/documents/queue.ts';
import type { OriginalStorage } from '../src/documents/storage.ts';
import { validateUpload } from '../src/documents/validate.ts';
import { ApiError } from '../src/http-errors.ts';
import { databaseEnv, readEnv } from '../src/env.ts';
import { collectionIndexes } from '../src/db/models.ts';

const env = readEnv(databaseEnv);

const client = new MongoClient(env.MONGODB_URI, { serverSelectionTimeoutMS: 8_000, socketTimeoutMS: 15_000 });

const db = client.db(`virallens_phase2_test_${randomUUID().replaceAll('-', '').slice(0, 16)}`);

const newOwner = () => `user_Phase2Test${randomUUID().replaceAll('-', '')}`;

const [first, second, third, fourth, fifth, sixth] = Array.from({ length: 6 }, newOwner);

const input = await validateUpload({ originalname: 'synthetic.txt', buffer: Buffer.from('Synthetic upload verification') }, {}, 100);

const objects = new Map<string, string>();

const jobs = new Map<string, Parameters<DocumentQueue['enqueue']>[0]>();

const letters = new Map<string, string>();

let losePutResponse = false;

let failPut = false;

let loseEnqueueResponse = false;

let failEnqueue = false;

let transient = false;

let mismatch = false;

let fastWorker = false;

let puts = 0;

let reads = 0;

const storage: OriginalStorage = {
  async head({ objectKey })
  {
    return objects.get(objectKey) ?? null;
  },
  async put({ objectKey })
  {
    if (failPut) throw new Error('Synthetic failure before B2 stores bytes.');

    puts += 1;

    const version = randomUUID();

    objects.set(objectKey, version);

    if (losePutResponse) throw new Error('Synthetic lost PUT response');

    return version;
  },
  async verify({ objectKey, objectVersionId })
  {
    reads += 1;

    if (transient) throw new Error('Synthetic storage timeout');

    if (mismatch) return 'mismatch';

    return objects.get(objectKey) === objectVersionId ? 'verified' : 'missing';
  },
};

const queue: DocumentQueue = {
  async enqueue(payload, id)
  {
    if (failEnqueue) throw new Error('Synthetic Redis outage');

    jobs.set(id, payload);

    if (fastWorker) await service.verify(payload, id, 1);

    if (loseEnqueueResponse) throw new Error('Synthetic lost Redis response');
  },
  async failure()
  {
    return null;
  },
  async deadLetter(_payload, id, code)
  {
    letters.set(id, code);
  },
};

const service = createDocumentsService({ client, db, queue, storage, maxDocuments: 1 });

const withCode = (code: string) => (error: unknown) => error instanceof ApiError && error.code === code;

try
{
  for (const [name, indexes] of Object.entries(collectionIndexes))
  {
    await db.collection(name).createIndexes(indexes);
  }

  const keys = [randomUUID(), randomUUID()];

  const competing = await Promise.allSettled(keys.map((key) => service.upload(first, key, input)));

  const accepted = competing.findIndex((result) => result.status === 'fulfilled');

  const denied = competing[accepted === 0 ? 1 : 0];

  const outcome = competing.map((result) => result.status === 'fulfilled'
    ? result.value.status
    : [result.reason?.name, result.reason?.code, result.reason?.codeName].filter(Boolean).join('/')).join(', ');

  assert(accepted >= 0 && denied.status === 'rejected' && withCode('DOCUMENT_LIMIT')(denied.reason), outcome);

  const original = await service.upload(first, keys[accepted], input);

  assert.equal(puts, 1);

  await assert.rejects(service.upload(first, keys[accepted], { ...input, fingerprint: 'changed' }), withCode('CONFLICT'));

  assert.deepEqual((await service.list(first, { limit: 20 })).documents.map((document) => document.documentId), [original.documentId]);

  assert.deepEqual((await service.list(second, { limit: 20 })).documents, []);

  await assert.rejects(service.detail(second, original.documentId), withCode('NOT_FOUND'));

  await assert.rejects(service.retry(second, original.documentId, original.versionId), withCode('NOT_FOUND'));

  console.log('PASS Atlas transaction quota, upload idempotency, and tenant isolation.');

  failEnqueue = true;

  const unscheduled = await service.upload(second, randomUUID(), input);

  assert.equal(unscheduled.status, 'FAILED');

  assert.equal(unscheduled.failure, 'ENQUEUE_FAILED');

  assert.equal(unscheduled.retryable, true);

  failEnqueue = false;

  await Promise.all([service.retry(second, unscheduled.documentId, unscheduled.versionId), service.retry(second, unscheduled.documentId, unscheduled.versionId)]);

  const firstJob = `verify-${unscheduled.versionId}-0`;

  const payload = jobs.get(firstJob)!;

  assert.equal(jobs.size, 2);

  assert.deepEqual(Object.keys(payload).sort(), ['documentId', 'versionId']);

  transient = true;

  for (let attempt = 1; attempt <= 5; attempt += 1)
  {
    await assert.rejects(service.verify(payload, firstJob, attempt), /VERIFY_UNAVAILABLE/);

    const status = await service.detail(second, unscheduled.documentId);

    assert.equal(status.status, attempt === 5 ? 'FAILED' : 'PROCESSING');
  }

  transient = false;

  const staleReads = reads;

  await Promise.all([service.retry(second, unscheduled.documentId, unscheduled.versionId), service.retry(second, unscheduled.documentId, unscheduled.versionId)]);

  await service.verify(payload, firstJob, 5);

  assert.equal(reads, staleReads);

  const replay = `verify-${unscheduled.versionId}-1`;

  await service.verify(jobs.get(replay)!, replay, 1);

  await service.reconcile();

  assert.equal(letters.get(firstJob), 'VERIFY_UNAVAILABLE');

  assert.equal((await service.detail(second, unscheduled.documentId)).status, 'AWAITING_INDEX');

  console.log('PASS enqueue outage, five attempts, dead-letter delivery, single retry generation, and stale job fencing.');

  const beforeLostPut = puts;

  const thirdKey = randomUUID();

  losePutResponse = true;

  await assert.rejects(service.upload(third, thirdKey, input), withCode('STORAGE_UNAVAILABLE'));

  losePutResponse = false;

  await db.collection('document_versions').updateOne({ userId: third }, {
    $set: { 'uploadLease.until': new Date(0), nextReconcileAt: new Date(0) },
  });

  await service.reconcile();

  const adopted = await service.upload(third, thirdKey, input);

  assert.equal(adopted.status, 'QUEUED');

  assert.equal(puts, beforeLostPut + 1);

  console.log('PASS reconciliation adopted the stored upload after a lost PUT response.');

  failPut = true;

  await assert.rejects(service.upload(sixth, randomUUID(), input), withCode('STORAGE_UNAVAILABLE'));

  failPut = false;

  await db.collection('document_versions').updateOne({ userId: sixth }, {
    $set: { 'uploadLease.until': new Date(0), nextReconcileAt: new Date(0) },
  });

  await service.reconcile();

  assert.deepEqual((await service.list(sixth, { limit: 20 })).documents, []);

  assert.equal((await service.upload(sixth, randomUUID(), input)).status, 'QUEUED');

  console.log('PASS reconciliation released quota for an expired reservation with no object.');

  fastWorker = true;

  loseEnqueueResponse = true;

  const fast = await service.upload(fourth, randomUUID(), input);

  assert.equal(fast.status, 'AWAITING_INDEX');

  assert.equal(fast.activeVersionId, undefined);

  fastWorker = false;

  loseEnqueueResponse = false;

  const corrupt = await service.upload(fifth, randomUUID(), input);

  const corruptJob = `verify-${corrupt.versionId}-0`;

  mismatch = true;

  assert.equal(await service.verify(jobs.get(corruptJob)!, corruptJob, 1), 'INTEGRITY_MISMATCH');

  assert.equal((await service.detail(fifth, corrupt.documentId)).retryable, false);

  await assert.rejects(service.retry(fifth, corrupt.documentId, corrupt.versionId), withCode('CONFLICT'));

  console.log('PASS fast worker state cannot regress and corrupt objects require re-upload.');
}
finally
{
  try
  {
    await db.dropDatabase();
  }
  finally
  {
    await client.close();
  }
}
