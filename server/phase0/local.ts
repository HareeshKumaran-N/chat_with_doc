import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { extraction, recordsFor, splitPdf, validateBatch } from './extraction.ts';
import { createFixture } from './fixture.ts';

const fixture = await createFixture();
assert.equal((await PDFDocument.load(fixture)).getPageCount(), 6);
const batches = [];
for await (const batch of splitPdf(fixture)) {
  assert.equal((await PDFDocument.load(batch.bytes)).getPageCount(), batch.count);
  batches.push([batch.offset, batch.count]);
}
assert.deepEqual(batches, [[0, 5], [5, 1]]);

const output = extraction.parse({ pages: [{ pageNumber: 1, unreadable: false, blocks: [
  { type: 'table', headers: ['Mode', 'Weekday cap (USD)', 'Weekend cap (USD)'], rows: [['Rail', '68', '96']] },
] }] });
assert.deepEqual(recordsFor(validateBatch(output, 5, 1)), [{
  _id: 'fixture-p6-b0-c0', chunk_text: 'Mode: Rail\nWeekday cap (USD): 68\nWeekend cap (USD): 96', pageNumber: 6,
}]);
assert.throws(() => validateBatch(output, 0, 2), /Expected batch-local pages/);
assert.throws(() => validateBatch({ pages: [{ ...output.pages[0], pageNumber: 6 }] }, 5, 1), /Expected batch-local pages/);
assert.throws(() => validateBatch({ pages: [{ ...output.pages[0], unreadable: true }] }, 0, 1), /readable/);
assert.throws(() => validateBatch({ pages: [{ pageNumber: 1, unreadable: false, blocks: [
  { type: 'table', headers: ['Mode', 'Cap'], rows: [['Rail']] },
] }] }, 0, 1), /Malformed table/);

if (process.argv[2]) await writeFile(process.argv[2], fixture, { flag: 'wx' });
console.log('PASS synthetic PDF, split sizes, original page mapping, table normalization, and malformed extraction checks.');
