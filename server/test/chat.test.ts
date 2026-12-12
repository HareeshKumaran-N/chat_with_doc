import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ObjectId } from 'mongodb';
import { groundedAnswer } from '../src/chat/service.ts';
import type { ModelAnswer } from '../src/chat/model.ts';

const text = 'Sick leave: 14 days per year for all full-time employees.';

const supplied = [{ id: 'E1', text, name: 'Policy' }];

const source = { kind: 'page' as const, pageNumber: 3 };

const hit = {
  documentId: new ObjectId().toHexString(), versionId: new ObjectId().toHexString(), extractionId: new ObjectId().toHexString(),
  blockId: 'b0', source, excerpt: text, text, name: 'Policy',
};

const hits = new Map([['E1', hit], ['E2', hit]]);

test('assigns citation numbers from checked exact quotes and keeps page locators', () => {
  const result = groundedAnswer({ status: 'answered', claims: [
    { text: 'Sick leave is 14 days per year.', support: [{ id: 'E1', quote: '14 days per year' }] },
    { text: 'Full-time employees are eligible.', support: [{ id: 'E1', quote: 'all full-time employees' }] },
  ] }, supplied, hits);

  assert.equal(result.status, 'complete');

  assert.equal(result.content, 'Sick leave is 14 days per year. [1]\n\nFull-time employees are eligible. [2]');

  assert.deepEqual(result.citations.map((citation) => citation.source), [source, source]);

  assert.equal(result.citations[0]?.versionId.toHexString(), hit.versionId);
});

test('abstains for invented citations, incorrect quotes and missing support', () => {
  const candidates: ModelAnswer[] = [
    { status: 'answered', claims: [{ text: 'A guess.', support: [] }] },
    { status: 'answered', claims: [{ text: 'A guess.', support: [{ id: 'E2', quote: text }] }] },
    { status: 'answered', claims: [{ text: 'A guess.', support: [{ id: 'E1', quote: '15 days' }] }] },
    { status: 'answered', claims: [{ text: 'A guess. [1]', support: [{ id: 'E1', quote: text }] }] },
  ];

  for (const candidate of candidates) {
    const result = groundedAnswer(candidate, supplied, hits);

    assert.equal(result.status, 'abstained');

    assert.deepEqual(result.citations, []);
  }
});
