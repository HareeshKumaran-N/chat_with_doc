import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { MongoClient, ObjectId } from 'mongodb';
import { PDFDocument } from 'pdf-lib';
import { createChatsService } from '../src/chat/service.ts';
import type { ChatModel, ModelHistory } from '../src/chat/model.ts';
import { collectionIndexes } from '../src/db/models.ts';
import type { DocumentRecord, ExtractionRecord, VersionRecord } from '../src/db/models.ts';
import { createDocumentCleanup } from '../src/documents/cleanup.ts';
import type { DocumentJob, DocumentQueue } from '../src/documents/queue.ts';
import { createDocumentsService } from '../src/documents/service.ts';
import type { OriginalStorage } from '../src/documents/storage.ts';
import { validateUpload } from '../src/documents/validate.ts';
import { databaseEnv, readEnv } from '../src/config/env.ts';
import { ApiError } from '../src/http-errors.ts';
import { CapacityDelay } from '../src/knowledge/errors.ts';
import type { KnowledgeIndex } from '../src/knowledge/index.ts';
import { createIngestion } from '../src/knowledge/ingest.ts';
import { createKnowledgeSearch } from '../src/knowledge/search.ts';
import type { IndexChunk } from '../src/knowledge/text.ts';

const env = readEnv(databaseEnv);

const client = new MongoClient(env.MONGODB_URI, { serverSelectionTimeoutMS: 8_000, socketTimeoutMS: 15_000 });

const db = client.db(`virallens_p3_${randomUUID().replaceAll('-', '').slice(0, 16)}`);

const user = 'user_Phase3Test';

const other = 'user_Phase3Other';

const jobs = new Map<string, DocumentJob>();

const vectors = new Map<string, IndexChunk & { batchKey: string }>();

const requestedPages: number[] = [];

let reads = 0;

let upserts = 0;

let pauseExtraction = true;

let pauseVisibility = true;

let unconfirmed = true;

const storage: OriginalStorage = {
  async head() {
    return null;
  },
  async put() {
    return 'synthetic-object';
  },
  async verify() {
    return 'verified';
  },
};

const queue: DocumentQueue = {
  async enqueue(payload, id) {
    jobs.set(id, payload);
  },
  async failure() {
    return null;
  },
  async deadLetter() {},
};

const index: KnowledgeIndex = {
  maxTokens: 8_000,
  async describe() {
    return { host: 'synthetic-index', model: 'llama-text-embed-v2' };
  },
  async upsert(namespace, chunks, batchKey) {
    assert.equal(namespace, user);

    upserts += 1;

    for (const chunk of chunks) vectors.set(chunk._id, { ...chunk, batchKey });
  },
  async search(namespace, _query, filter) {
    assert([user, other].includes(namespace));

    if (filter.batchKey && pauseVisibility) {
      pauseVisibility = false;

      throw new CapacityDelay(Date.now() + 60_000);
    }

    if (filter.batchKey && unconfirmed) return [];

    // Return all namespaces and versions on purpose to exercise the MongoDB checks.
    return [...vectors.values()];
  },
};

const service = createDocumentsService({ client, db, queue, storage, maxDocuments: 50 });

const { search, retrieve } = createKnowledgeSearch(db, index, async () => {});

const versions = db.collection<VersionRecord>('document_versions');

const documents = db.collection<DocumentRecord>('documents');

const evidence = db.collection<ExtractionRecord>('extractions');

const now = new Date();

await client.connect();

try {
  for (const [name, indexes] of Object.entries(collectionIndexes)) await db.collection(name).createIndexes(indexes);

  const pdf = await PDFDocument.create();

  pdf.addPage();

  pdf.addPage();

  const bytes = Buffer.from(await pdf.save());

  const input = await validateUpload({ originalname: 'evidence.pdf', buffer: bytes }, {}, 100);

  const fixture = await service.upload(user, randomUUID(), input);

  const version = new ObjectId(fixture.versionId);

  const document = new ObjectId(fixture.documentId);

  const originalJob = `verify-${fixture.versionId}-0`;

  await service.verify(jobs.get(originalJob)!, originalJob, 1);

  assert.equal((await service.detail(user, fixture.documentId)).status, 'AWAITING_INDEX');

  await service.reconcile(true);

  const id = `verify-${fixture.versionId}-1`;

  const payload = jobs.get(id)!;

  const ingest = createIngestion({
    client, db, index,
    async readOriginal() {
      reads += 1;

      return { outcome: 'verified', bytes };
    },
    pdf: {
      model: 'synthetic-model', batchSize: 1,
      async extract(_batch, offset, count, context) {
        assert.equal(count, 1);

        requestedPages.push(offset + 1);

        if (offset === 1) {
          assert.deepEqual(context.tableHeaders, ['Mode', 'Weekend cap']);

          if (pauseExtraction) {
            pauseExtraction = false;

            throw new CapacityDelay(Date.now() + 60_000);
          }
        }

        return [{
          segmentIndex: offset, source: { kind: 'page', pageNumber: offset + 1 },
          blocks: [
            { type: 'table', blockId: 'b0', headers: ['Mode', 'Weekend cap'], rows: [[offset ? 'Rail' : 'Bus', '96']] },
            { type: 'paragraph', blockId: 'b1', text: 'Synthetic footer' },
          ],
        }];
      },
    },
  });

  const invoke = (attempt: number) => service.verify(payload, id, attempt, ingest);

  const allowRetry = () => versions.updateOne({ _id: version, userId: user }, { $set: { retryAt: new Date(0) } });

  await assert.rejects(invoke(1), CapacityDelay);

  const waiting = await service.detail(user, fixture.documentId);

  assert.equal(waiting.status, 'WAITING_CAPACITY');

  assert.equal(waiting.stage, 'extracting');

  assert(waiting.retryAt);

  assert.equal(await evidence.countDocuments({ versionId: version }), 1);

  await assert.rejects(invoke(1), CapacityDelay);

  assert.deepEqual(requestedPages, [1, 2]);

  assert.deepEqual(await search(user, 'Rail'), { matches: [] });

  await allowRetry();

  await assert.rejects(invoke(1), CapacityDelay);

  assert.deepEqual(requestedPages, [1, 2, 2]);

  assert.equal(reads, 2);

  assert.equal(upserts, 1);

  const partial = await versions.findOne({ _id: version });

  assert.equal(partial?.upsertedBatches, 1);

  assert.equal(partial.indexedBatches, undefined);

  assert.equal(partial.attempts, 1);

  assert.deepEqual(await search(user, 'Rail'), { matches: [] });

  await allowRetry();

  await assert.rejects(invoke(1), /INDEX_UNAVAILABLE/);

  assert.equal((await service.detail(user, fixture.documentId)).activeVersionId, undefined);

  unconfirmed = false;

  await invoke(2);

  await invoke(2);

  assert.equal(upserts, 1);

  assert.equal(reads, 2);

  assert.equal(await evidence.countDocuments({ versionId: version }), 2);

  assert.equal((await service.detail(user, fixture.documentId)).status, 'READY');

  const result = await search(user, 'Rail');

  assert(result.matches.some((hit) => hit.versionId === fixture.versionId && hit.source.kind === 'page' &&
    hit.source.pageNumber === 2 && hit.excerpt.includes('Mode: Rail')));

  const otherId = new ObjectId();

  const otherVersion = new ObjectId();

  await documents.insertOne({
    _id: otherId, userId: other, lifecycle: 'ACTIVE', name: 'Other', tags: [], activeVersionId: otherVersion,
    createdAt: now, updatedAt: now,
  });

  const ready = await versions.findOne({ _id: version });

  assert(ready);

  await versions.insertOne({ ...ready, _id: otherVersion, documentId: otherId, userId: other });

  assert.deepEqual(await search(other, 'Rail'), { matches: [] });

  let removeDuringAnswer = false;

  let intent: Awaited<ReturnType<ChatModel['rewrite']>>['intent'] = 'document';

  let observedHistory: ModelHistory[] = [];

  let retrievalCalls = 0;

  const chat = createChatsService({
    client, db,
    async retrieve(userId, query) {
      retrievalCalls += 1;

      return retrieve(userId, query);
    },
    async reserve() {},
    async readOriginal() {
      return { outcome: 'verified', bytes };
    },
    model: {
      async rewrite(question, history) {
        observedHistory = history;

        return { intent, query: question };
      },
      async answer(_question, _query, supplied, history) {
        assert.deepEqual(history, observedHistory);

        const evidence = supplied.find((item) => item.text.includes('Mode: Rail'));

        assert(evidence);

        if (removeDuringAnswer) await documents.updateOne({ _id: document, userId: user }, { $set: { lifecycle: 'DELETING' } });

        return { result: { status: 'answered', parts: [
          { kind: 'fact', text: 'Rail has a weekend cap of 96.', support: [{ id: evidence.id, quote: 'Weekend cap: 96' }] },
        ] }, supplied };
      },
    },
  });

  const denied = (error: unknown) => error instanceof ApiError && error.status === 404;

  const conversation = await chat.create(user);

  const inputTurn = { requestId: randomUUID(), question: 'What is the Rail cap?' };

  const [first, replay] = await Promise.all([
    chat.send(user, conversation.id, inputTurn),
    chat.send(user, conversation.id, inputTurn),
  ]);

  assert.deepEqual(first, replay);

  assert.equal(first.assistant.status, 'complete');

  assert.equal(first.assistant.citations[0].versionId, fixture.versionId);

  assert.equal((await chat.history(user, conversation.id)).messages.length, 2);

  const dependentChat = await chat.create(user);

  const storedAnswer = await db.collection('messages').findOne({ userId: user, conversationId: new ObjectId(conversation.id), role: 'assistant' });

  assert(storedAnswer);

  const dependentMessage = new ObjectId();

  await db.collection('messages').insertOne({
    ...storedAnswer, _id: dependentMessage, conversationId: new ObjectId(dependentChat.id), requestId: randomUUID(), ordinal: 0,
    content: 'Context-dependent clarification', citations: [], contextSources: [{ documentId: document, versionId: version }],
  });

  assert.equal((await chat.history(user, dependentChat.id)).messages[0].status, 'complete');

  for (const social of ['greeting', 'acknowledgement', 'capability', 'unrelated'] as const) {
    intent = social;

    const socialChat = await chat.create(user);

    const before = retrievalCalls;

    const turn = { requestId: randomUUID(), question: social };

    const response = await chat.send(user, socialChat.id, turn);

    assert.equal(response.assistant.status, 'complete');

    assert.deepEqual(response.assistant.citations, []);

    assert.deepEqual(await chat.send(user, socialChat.id, turn), response);

    assert.equal(retrievalCalls, before);
  }

  intent = 'uncertain';

  assert.deepEqual(await chat.list(other), { conversations: [], nextCursor: null });

  await assert.rejects(chat.history(other, conversation.id), denied);

  await assert.rejects(chat.send(other, conversation.id, inputTurn), denied);

  await assert.rejects(chat.original(other, fixture.documentId, fixture.versionId), denied);

  assert.deepEqual((await chat.original(user, fixture.documentId, fixture.versionId)).bytes, bytes);

  removeDuringAnswer = true;

  const stale = await chat.send(user, conversation.id, { requestId: randomUUID(), question: 'What about on weekends?' });

  assert.deepEqual(observedHistory.map((row) => row.role), ['user', 'assistant']);

  assert.equal(stale.assistant.status, 'abstained');

  assert.deepEqual(stale.assistant.citations, []);

  const history = await chat.history(user, conversation.id);

  assert.equal(history.messages[1].status, 'invalidated');

  assert.deepEqual(history.messages[1].citations, []);

  assert.equal((await chat.history(user, dependentChat.id)).messages[0].status, 'invalidated');

  await assert.rejects(chat.original(user, fixture.documentId, fixture.versionId), denied);

  removeDuringAnswer = false;

  await chat.send(user, conversation.id, { requestId: randomUUID(), question: 'Could you clarify?' });

  assert(!observedHistory.some((row) => row.role === 'assistant' && row.content.includes('weekend cap of 96')));

  assert(observedHistory.length <= 12);

  console.log('PASS Atlas chat ownership, duplicate turn recovery, private downloads, and invalidation during generation.');

  assert.deepEqual(await search(user, 'Rail'), { matches: [] });

  console.log('PASS Atlas checkpoint resume, rate-limit wait, visibility gating, historical migration, idempotence, and tenant/lifecycle scoping.');

  // Restore the synthetic document after the chat invalidation check.
  await documents.updateOne({ _id: document, userId: user }, { $set: { lifecycle: 'ACTIVE' } });

  const replacementKey = randomUUID();

  const replacement = await service.replace(user, fixture.documentId, replacementKey, input);

  assert.equal(replacement.activeVersionId, fixture.versionId);

  assert.notEqual(replacement.versionId, fixture.versionId);

  assert.equal((await service.replace(user, fixture.documentId, replacementKey, input)).versionId, replacement.versionId);

  await assert.rejects(service.replace(other, fixture.documentId, randomUUID(), input), denied);

  await assert.rejects(service.replace(user, fixture.documentId, randomUUID(), input), (error) =>
    error instanceof ApiError && error.status === 409);

  assert((await search(user, 'Rail')).matches.every((hit) => hit.versionId === fixture.versionId));

  const replacementJob = `verify-${replacement.versionId}-0`;

  await service.verify(jobs.get(replacementJob)!, replacementJob, 1, ingest);

  assert.equal((await service.detail(user, fixture.documentId)).activeVersionId, replacement.versionId);

  assert.equal((await versions.findOne({ _id: version }))?.status, 'SUPERSEDED');

  const replacementHits = (await search(user, 'Rail')).matches;

  assert(replacementHits.length && replacementHits.every((hit) => hit.versionId === replacement.versionId));

  await assert.rejects(chat.original(user, fixture.documentId, fixture.versionId), denied);

  assert.equal((await chat.history(user, conversation.id)).messages[1].status, 'invalidated');

  console.log('PASS replacement idempotency, owner checks, active-version swap, and stale-source exclusion.');

  await assert.rejects(service.requestDeletion(other, fixture.documentId), denied);

  assert.equal((await service.requestDeletion(user, fixture.documentId)).lifecycle, 'DELETING');

  assert.equal((await service.requestDeletion(user, fixture.documentId)).lifecycle, 'DELETING');

  assert.deepEqual(await search(user, 'Rail'), { matches: [] });

  await assert.rejects(chat.original(user, fixture.documentId, replacement.versionId), denied);

  const quota = db.collection<{ _id: string; count: number }>('document_quotas');

  assert.equal((await quota.findOne({ _id: user }))?.count, 0);

  const removed = new Set<string>();

  let originalsRemoved = false;

  const cleanup = createDocumentCleanup(client, db, {
    async removeOriginal(key) {
      assert(key.startsWith(`users/${user}/documents/${fixture.documentId}/`));

      return originalsRemoved;
    },
    async removeVersion(owner, host, versionId) {
      assert.equal(owner, user);

      assert.equal(host, 'synthetic-index');

      removed.add(versionId);

      for (const [id, chunk] of vectors) if (chunk.versionId === versionId) vectors.delete(id);

      return true;
    },
    async removeVersionJobs(versionId) {
      for (const [id, job] of jobs) if (job.versionId === versionId) jobs.delete(id);
    },
  });

  // A fresh writer lease keeps both versions outside physical cleanup.
  await versions.updateMany({ userId: user, documentId: document }, {
    $set: { indexWriteUntil: new Date(Date.now() + 60_000) },
  });

  await cleanup();

  assert.equal(removed.size, 0);

  await versions.updateMany({ userId: user, documentId: document }, { $unset: { indexWriteUntil: '', queueWriteUntil: '' } });

  await documents.updateOne({ _id: document, userId: user }, { $set: { deleteCheckAt: new Date(0) } });

  await cleanup();

  assert.equal((await service.requestDeletion(user, fixture.documentId)).lifecycle, 'DELETING');

  originalsRemoved = true;

  await versions.updateMany({ userId: user, documentId: document }, { $set: { purgeAfter: new Date(0) } });

  await documents.updateOne({ _id: document, userId: user }, { $set: { deleteCheckAt: new Date(0) } });

  await cleanup();

  assert.deepEqual(removed, new Set([fixture.versionId, replacement.versionId]));

  assert.equal(vectors.size, 0);

  assert.equal(jobs.size, 0);

  assert.equal(await evidence.countDocuments({ documentId: document }), 0);

  assert.equal(await versions.countDocuments({ documentId: document }), 0);

  assert.equal((await service.requestDeletion(user, fixture.documentId)).lifecycle, 'DELETED');

  const savedMessage = await db.collection('messages').findOne({ userId: user, role: 'assistant', invalidatedAt: { $exists: true } });

  assert.deepEqual(savedMessage?.citations, []);

  assert(!savedMessage?.content.includes('96'));

  console.log('PASS deletion tombstone, writer lease, cleanup, and chat redaction.');

  const redactedDependency = await db.collection('messages').findOne({ _id: dependentMessage });

  assert(redactedDependency?.invalidatedAt);

  assert.deepEqual(redactedDependency.contextSources, []);
} finally {
  try {
    await db.dropDatabase();
  } finally {
    await client.close();
  }
}
