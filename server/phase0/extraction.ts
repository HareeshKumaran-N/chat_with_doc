import { PDFDocument } from 'pdf-lib';
import { z } from 'zod';

const block = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('text'), text: z.string() }),
  z.strictObject({ type: z.literal('table'), headers: z.array(z.string()), rows: z.array(z.array(z.string())) }),
]);

export const extraction = z.strictObject({
  pages: z.array(z.strictObject({ pageNumber: z.number().int(), unreadable: z.boolean(), blocks: z.array(block) })),
});

export type Extraction = z.infer<typeof extraction>;
export class ExtractionValidationError extends Error {}

export async function* splitPdf(bytes: Uint8Array) {
  const original = await PDFDocument.load(bytes);
  const pageCount = original.getPageCount();
  for (let offset = 0; offset < pageCount; offset += 5) {
    const count = Math.min(5, pageCount - offset);
    const batch = await PDFDocument.create();
    const pages = await batch.copyPages(original, Array.from({ length: count }, (_, index) => offset + index));
    pages.forEach((page) => batch.addPage(page));
    yield { bytes: await batch.save(), offset, count };
  }
}

export function validateBatch(output: Extraction, offset: number, count: number): Extraction['pages'] {
  if (output.pages.length !== count || output.pages.some((page, index) => page.pageNumber !== index + 1)) {
    throw new ExtractionValidationError(`Expected batch-local pages 1–${count}. Received page numbers ${output.pages.map(({ pageNumber }) => pageNumber).join(', ')}.`);
  }

  return output.pages.map((page) => {
    if (page.unreadable || page.blocks.length === 0) {
      throw new ExtractionValidationError(`No readable evidence on fixture page ${offset + page.pageNumber}.`);
    }
    for (const block of page.blocks) {
      if (block.type === 'table' && (!block.headers.length || !block.rows.length || block.rows.some((row) => row.length !== block.headers.length))) {
        throw new ExtractionValidationError(`Malformed table on fixture page ${offset + page.pageNumber}.`);
      }
    }
    return { ...page, pageNumber: offset + page.pageNumber };
  });
}

export function recordsFor(pages: Extraction['pages']) {
  return pages.flatMap(({ pageNumber, blocks }) => blocks.flatMap((block, blockIndex) => {
    const texts = block.type === 'text' ? [block.text] : block.rows.map((row) =>
      block.headers.map((header, column) => `${header.trim()}: ${row[column].trim()}`).join('\n'));
    return texts.filter((text) => text.trim()).map((text, chunk) => ({
      _id: `fixture-p${pageNumber}-b${blockIndex}-c${chunk}`,
      chunk_text: text,
      pageNumber,
    }));
  }));
}
