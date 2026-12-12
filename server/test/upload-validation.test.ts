import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { ApiError } from '../src/http-errors.ts';
import { validateUpload } from '../src/documents/validate.ts';

const file = (originalname: string, bytes: Uint8Array | string) => ({
  originalname, buffer: typeof bytes === 'string' ? Buffer.from(bytes, 'utf8') : Buffer.from(bytes),
});

function withCode(code: string) {
  return (error: unknown) => error instanceof ApiError && error.code === code;
}

test('validates UTF-8, normalizes metadata and hashes the original bytes', async () => {
  const input = file('notes.md', '# Sample\nPrice: £42');

  const first = await validateUpload(input, { tags: '[" test "]' }, 100);

  const second = await validateUpload(input, { tags: '["test"]' }, 100);

  assert.equal(first.mimeType, 'text/markdown');

  assert.equal(first.name, 'notes.md');

  assert.deepEqual(first.tags, ['test']);

  assert.equal(first.fingerprint, second.fingerprint);

  assert.notEqual(first.fingerprint, (await validateUpload(input, { name: 'Changed' }, 100)).fingerprint);

  assert.equal(first.bytes, input.buffer);

  assert.match(first.sha256, /^[0-9a-f]{64}$/);
});

test('rejects unsupported and mismatched media, malformed text and unknown metadata', async () => {
  await assert.rejects(validateUpload(file('image.png', 'hi'), {}, 100), withCode('UNSUPPORTED_MEDIA'));

  await assert.rejects(validateUpload(file('example.pdf', 'hi'), {}, 100), withCode('UNSUPPORTED_MEDIA'));

  await assert.rejects(validateUpload(file('example.txt', '%PDF-1.7'), {}, 100), withCode('UNSUPPORTED_MEDIA'));

  await assert.rejects(validateUpload(file('example.txt', Buffer.from([0xf0, 0x28])), {}, 100), withCode('INVALID_DOCUMENT'));

  await assert.rejects(validateUpload(file('example.txt', 'x\u0000y'), {}, 100), withCode('INVALID_DOCUMENT'));

  await assert.rejects(validateUpload(file('example.txt', 'hello'), { userId: 'user_wrong' }, 100), withCode('INVALID_REQUEST'));
});

test('rejects damaged and encrypted PDFs and enforces the configured page limit', async () => {
  const pdf = await PDFDocument.create();

  pdf.addPage();

  pdf.addPage();

  const bytes = await pdf.save();

  assert.equal((await validateUpload(file('sample.pdf', bytes), {}, 2)).pageCount, 2);

  await assert.rejects(validateUpload(file('sample.pdf', bytes), {}, 1), withCode('UPLOAD_TOO_LARGE'));

  await assert.rejects(validateUpload(file('bad.pdf', '%PDF-1.7\ninvalid'), {}, 100), withCode('INVALID_DOCUMENT'));

  pdf.context.trailerInfo.Encrypt = pdf.context.register(pdf.context.obj({ Filter: 'Standard' }));

  await assert.rejects(validateUpload(file('locked.pdf', await pdf.save()), {}, 100), withCode('INVALID_DOCUMENT'));
});
