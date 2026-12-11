import type { ExtractionRecord } from '../db/models.ts';

export type EvidenceBlock = ExtractionRecord['blocks'][number];

export type PreparedSegment = Pick<ExtractionRecord, 'segmentIndex' | 'source' | 'blocks'>;

type Table = Extract<EvidenceBlock, { type: 'table' }>;

function markdownRow(line: string)
{
  return line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/)
    .map((value) => value.trim().replace(/\\\|/g, '|'));
}

export function* prepareText(text: string, markdown: boolean): Generator<PreparedSegment>
{
  const lines = text.split(/\r\n|\n|\r/);

  let segmentIndex = 0;

  let inFence: { marker: string; width: number } | undefined;

  let cursor = 0;

  while (cursor < lines.length)
  {
    if (!lines[cursor].trim())
    {
      cursor += 1;

      continue;
    }

    const start = cursor;

    const line = lines[cursor];

    const blockId = `l${start + 1}`;

    const marker = markdown ? /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line) : null;

    if (marker && !inFence)
    {
      inFence = { marker: marker[1][0], width: marker[1].length };
    }
    else if (marker && inFence?.marker === marker[1][0] && marker[1].length >= inFence.width && !marker[2].trim())
    {
      inFence = undefined;
    }

    const heading = markdown && !inFence && /^ {0,3}#{1,6}\s+(.+)$/.exec(line);

    const headers = markdown && !inFence && !marker && line.includes('|') ? markdownRow(line) : [];

    const separator = headers.length > 1 && cursor + 1 < lines.length ? markdownRow(lines[cursor + 1]) : [];

    let block: EvidenceBlock;

    if (heading)
    {
      block = { type: 'heading', blockId, text: heading[1].replace(/\s+#+\s*$/, '').trim() };

      cursor += 1;
    }
    else if (headers.length > 1 && headers.length === separator.length &&
        separator.every((value) => /^:?-{3,}:?$/.test(value)) && markdownRow(lines[cursor + 2] ?? '').length === headers.length)
    {
      cursor += 2;

      let firstRow = true;

      // Give each bounded table segment its own row span and repeat the original headers.
      while (cursor < lines.length && lines[cursor].includes('|'))
      {
        const rowStart = firstRow ? start : cursor;

        const rows: Table['rows'] = [];

        while (rows.length < 32 && cursor < lines.length && lines[cursor].includes('|'))
        {
          const row = markdownRow(lines[cursor]);

          if (row.length !== headers.length) break;

          rows.push(row);

          cursor += 1;
        }

        if (!rows.length) break;

        yield {
          segmentIndex: segmentIndex++, source: { kind: 'lines', lineStart: rowStart + 1, lineEnd: cursor },
          blocks: [{ type: 'table', blockId: `l${rowStart + 1}`, headers, rows }],
        };

        firstRow = false;
      }

      continue;
    }
    else
    {
      const paragraph = [line];

      cursor += 1;

      while (cursor < lines.length && paragraph.length < 24 && lines[cursor].trim() &&
          (!markdown || !/^ {0,3}(?:#{1,6}\s|`{3,}|~{3,})/.test(lines[cursor])) &&
          (!markdown || inFence || !lines[cursor].includes('|')))
      {
        paragraph.push(lines[cursor++]);
      }

      block = { type: 'paragraph', blockId, text: paragraph.join('\n') };
    }

    yield {
      segmentIndex: segmentIndex++, source: { kind: 'lines', lineStart: start + 1, lineEnd: cursor }, blocks: [block],
    };
  }
}

export const chunkByteLimit = 1600;

function* splitBounded(content: string, maxBytes: number)
{
  let part = '';

  let bytes = 0;

  for (const character of content)
  {
    const size = Buffer.byteLength(character);

    if (bytes + size > maxBytes)
    {
      if (part.trim()) yield part.trim();

      part = '';

      bytes = 0;
    }

    part += character;

    bytes += size;
  }

  if (part.trim()) yield part.trim();
}

export type IndexChunk = {
  _id: string; chunk_text: string; documentId: string; versionId: string;
  extractionId: string; blockId: string; piece: number;
  pageNumber?: number; lineStart?: number; lineEnd?: number;
};

export function* documentChunks(records: Iterable<ExtractionRecord>): Generator<IndexChunk>
{
  let heading = '';

  for (const record of records)
  {
    const documentId = record.documentId.toHexString();

    const versionId = record.versionId.toHexString();

    const extractionId = record._id.toHexString();

    const span = record.source.kind === 'page' ? { pageNumber: record.source.pageNumber }
      : { lineStart: record.source.lineStart, lineEnd: record.source.lineEnd };

    for (const block of record.blocks)
    {
      if (block.type === 'heading') heading = splitBounded(block.text.trim(), 240).next().value ?? '';

      const prefix = heading && block.type !== 'heading' ? `${heading}\n` : '';

      const tableRows = block.type === 'table' ? block.rows : [];

      const texts = block.type !== 'table' ? [block.text] : tableRows.map((row) =>
        block.headers.map((header, column) => `${header.trim()}: ${row[column].trim()}`).join('\n'));

      let piece = 0;

      for (const text of texts)
      {
        const label = block.type === 'table' ? splitBounded(block.headers.join(' | '), 200).next().value : undefined;

        const context = label && Buffer.byteLength(text) > chunkByteLimit - Buffer.byteLength(prefix)
          ? `${prefix}Columns: ${label}\n` : prefix;

        for (const part of splitBounded(text, chunkByteLimit - Buffer.byteLength(context)))
        {
          yield {
            _id: `${versionId}-${record.segmentIndex}-${block.blockId}-${piece}`,
            chunk_text: context + part, documentId, versionId, extractionId, blockId: block.blockId, piece, ...span,
          };

          piece += 1;
        }
      }
    }
  }
}
