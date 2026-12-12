import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { MongoClient, ObjectId } from 'mongodb';
import { PDFDocument } from 'pdf-lib';
import { createChatsService } from '../src/chat/service.ts';
import { collectionIndexes } from '../src/db/models.ts';
import type { DocumentRecord, ExtractionRecord, VersionRecord } from '../src/db/models.ts';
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

  const chat = createChatsService({
    client, db, retrieve,
    async reserve() {},
    async readOriginal() {
      return { outcome: 'verified', bytes };
    },
    model: {
      async rewrite(_question, questions) {
        assert.deepEqual(questions, ['What is the Rail cap?']);

        return 'Rail weekend cap';
      },
      async answer(_question, _query, supplied) {
        const evidence = supplied.find((item) => item.text.includes('Mode: Rail'));

        assert(evidence);

        if (removeDuringAnswer) await documents.updateOne({ _id: document, userId: user }, { $set: { lifecycle: 'DELETING' } });

        return { result: { status: 'answered', claims: [
          { text: 'Rail has a weekend cap of 96.', support: [{ id: evidence.id, quote: 'Weekend cap: 96' }] },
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

  assert.deepEqual(await chat.list(other), { conversations: [], nextCursor: null });

  await assert.rejects(chat.history(other, conversation.id), denied);

  await assert.rejects(chat.send(other, conversation.id, inputTurn), denied);

  await assert.rejects(chat.original(other, fixture.documentId, fixture.versionId), denied);

  assert.deepEqual((await chat.original(user, fixture.documentId, fixture.versionId)).bytes, bytes);

  removeDuringAnswer = true;

  const stale = await chat.send(user, conversation.id, { requestId: randomUUID(), question: 'What about on weekends?' });

  assert.equal(stale.assistant.status, 'abstained');

  assert.deepEqual(stale.assistant.citations, []);

  const history = await chat.history(user, conversation.id);

  assert.equal(history.messages[1].status, 'invalidated');

  assert.deepEqual(history.messages[1].citations, []);

  await assert.rejects(chat.original(user, fixture.documentId, fixture.versionId), denied);

  console.log('PASS Atlas chat ownership, duplicate turn recovery, private downloads, and invalidation during generation.');

  assert.deepEqual(await search(user, 'Rail'), { matches: [] });

  console.log('PASS Atlas checkpoint resume, rate-limit wait, visibility gating, historical migration, idempotence, and tenant/lifecycle scoping.');
} finally {
  try {
    await db.dropDatabase();
  } finally {
    await client.close();
  }
}
