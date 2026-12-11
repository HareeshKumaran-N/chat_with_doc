import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ObjectId } from 'mongodb';
import type { ExtractionRecord } from '../src/db/models.ts';
import { CapacityDelay, IngestionError } from '../src/knowledge/errors.ts';
import { createKnowledgeIndex } from '../src/knowledge/index.ts';
import { retryAt } from '../src/knowledge/limits.ts';
import { validatePdfPages } from '../src/knowledge/pdf.ts';
import { chunkByteLimit, documentChunks, prepareText } from '../src/knowledge/text.ts';

test('Markdown preserves headings, escaped table cells and original line evidence', () =>
{
  const records = [...prepareText('# Costs\r\n\r\n| Item | Amount |\r\n| --- | ---: |\r\n| A\\|B | 1,240 |\r\n', true)];

  assert.deepEqual(records.map(({ source }) => source), [
    { kind: 'lines', lineStart: 1, lineEnd: 1 }, { kind: 'lines', lineStart: 3, lineEnd: 5 },
  ]);

  const id = new ObjectId();

  const extraction = records.map((record): ExtractionRecord => ({
    ...record, _id: new ObjectId(), documentId: id, versionId: id, userId: 'user_Test',
    configVersion: 'test', complete: true, warnings: [], createdAt: new Date(), updatedAt: new Date(),
  }));

  const chunks = [...documentChunks(extraction)];

  assert.deepEqual(chunks, [...documentChunks(extraction)]);

  assert.equal(chunks[1].chunk_text, 'Costs\nItem: A|B\nAmount: 1,240');

  assert.equal(chunks[1].lineEnd, 5);
});

test('Chunking preserves original Unicode code points in bounded pieces', () =>
{
  const text = '𐍈🛰'.repeat(1000);

  const segments = [...prepareText(text, false)];

  const id = new ObjectId();

  const chunks = [...documentChunks(segments.map((segment): ExtractionRecord => ({
    ...segment, _id: id, documentId: id, versionId: id, userId: 'user_Test',
    configVersion: 'test', complete: true, warnings: [], createdAt: new Date(), updatedAt: new Date(),
  })))];

  assert.equal(chunks.map((chunk) => chunk.chunk_text).join(''), text);

  assert(chunks.every((chunk) => Buffer.byteLength(chunk.chunk_text) <= chunkByteLimit && chunk.lineStart === 1));

  assert.equal(new Set(chunks.map((chunk) => chunk._id)).size, chunks.length);
});

test('PDF validates the relative page sequence and maps it to original pages', () =>
{
  const pages = [
    { pageNumber: 1, unreadable: false, blocks: [] },
    { pageNumber: 2, unreadable: false, blocks: [{ type: 'table', headers: ['Region', 'Value'], rows: [['North', '14']] }] },
  ];

  const saved = validatePdfPages({ pages }, 4, 2);

  assert.deepEqual(saved.map((segment) => segment.source), [{ kind: 'page', pageNumber: 5 }, { kind: 'page', pageNumber: 6 }]);

  assert.throws(() => validatePdfPages({ pages: pages.toReversed() }, 4, 2), /EXTRACTION_FAILED/);

  assert.throws(() => validatePdfPages({ pages: [{ ...pages[0], unreadable: true }] }, 0, 1), /NO_READABLE_CONTENT/);

  assert.throws(() => validatePdfPages({ pages: [{
    ...pages[0], blocks: [{ type: 'table', headers: ['Region', 'Value'], rows: [['North']] }],
  }] }, 0, 1), /EXTRACTION_FAILED/);
});

test('Retry-After supports seconds, HTTP dates and an absent header', () =>
{
  assert.equal(retryAt('3', 1_000), 4_000);

  assert.equal(retryAt('Thu, 01 Jan 1970 00:00:04 GMT', 1_000), 4_000);

  assert.equal(retryAt(null, 1_000), 16_000);
});

test('Pinecone SDK preserves provider capacity and exhausted quota through its error wrapper', async (t) =>
{
  let mode: 'capacity' | 'minute' | 'quota' = 'capacity';

  let deferred = 0;

  const responses = {
    capacity: () => new Response('Too many requests', { status: 429, headers: { 'retry-after': '3' } }),
    minute: () => new Response('Per-minute token quota exceeded', { status: 429 }),
    quota: () => new Response('Read unit limit for the current month', { status: 429 }),
  };

  t.mock.method(globalThis, 'fetch', async () => responses[mode]());

  const index = createKnowledgeIndex('test-key', 'test-index', {
    maxTokens: 8_000,
    async reserve()
    {},
    async defer(until)
    {
      deferred = until;

      throw new CapacityDelay(until);
    },
  });

  await assert.rejects(index.describe(), CapacityDelay);

  assert(deferred > Date.now() + 1_000);

  mode = 'minute';

  await assert.rejects(index.describe(), CapacityDelay);

  mode = 'quota';

  await assert.rejects(index.describe(), (error) => error instanceof IngestionError && error.code === 'PROVIDER_QUOTA');
});
