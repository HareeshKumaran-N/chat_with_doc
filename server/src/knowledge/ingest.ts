import { BSON, ObjectId } from 'mongodb';
import type { Db, MongoClient } from 'mongodb';
import type { DocumentRecord, ExtractionRecord, VersionRecord } from '../db/models.ts';
import type { createOriginalStorage } from '../documents/storage.ts';
import { IngestionError } from './errors.ts';
import type { KnowledgeIndex } from './index.ts';
import { loadOriginalPdf, pdfBatch, SplitPdfBatch } from './pdf.ts';
import type { PdfExtractor } from './pdf.ts';
import { documentChunks, prepareText } from './text.ts';
import type { IndexChunk, PreparedSegment } from './text.ts';

function* indexBatches(records: ExtractionRecord[]) {
  let batch: IndexChunk[] = [];

  let bytes = 0;

  for (const chunk of documentChunks(records)) {
    const size = Buffer.byteLength(chunk.chunk_text);

    if (bytes + size > 8_000 || batch.length === 32) {
      yield batch;

      batch = [];

      bytes = 0;
    }

    batch.push(chunk);

    bytes += size;
  }

  if (batch.length) yield batch;
}

function precedingContext(records: ExtractionRecord[]) {
  const heading = records.findLast((record) => record.blocks.some((block) => block.type === 'heading'))
    ?.blocks.findLast((block) => block.type === 'heading');

  const lastTable = records.at(-1)?.blocks.findLast((block) => block.type === 'table');

  return {
    heading: heading?.type === 'heading' ? heading.text.slice(0, 400) : undefined,
    tableHeaders: lastTable?.type === 'table' ? lastTable.headers.slice(0, 24).map((header) => header.slice(0, 100)) : undefined,
  };
}

class Superseded extends Error {}

export function createIngestion({ client, db, readOriginal, pdf, index }: {
  client: MongoClient; db: Db; readOriginal: ReturnType<typeof createOriginalStorage>['read'];
  pdf: PdfExtractor; index: KnowledgeIndex;
}) {
  const versions = db.collection<VersionRecord>('document_versions');

  const extractions = db.collection<ExtractionRecord>('extractions');

  const documents = db.collection<DocumentRecord>('documents');

  return async function ingest(version: VersionRecord) {
    const owner = { documentId: version.documentId, userId: version.userId };

    const filter = { ...owner, _id: version._id, generation: version.generation, status: 'PROCESSING' as const, processingToken: version.processingToken };

    const pending = { _id: version.documentId, userId: version.userId, lifecycle: 'ACTIVE' as const, pendingVersionId: version._id };

    const configVersion = version.mimeType === 'application/pdf' ? `kb-v1:${pdf.model}` : 'kb-v1:literal';

    const key = { ...owner, versionId: version._id };

    async function checkpoint(set: Partial<VersionRecord>, records: ExtractionRecord[] = []) {
      const now = new Date();

      const change = { $set: { ...set, updatedAt: now }, $unset: { throttledSince: '' as const } };

      if (!records.length) {
        if (!(await versions.updateOne(filter, change)).matchedCount) throw new Superseded();

        return;
      }

      await client.withSession((session) => session.withTransaction(async () => {
        if (!(await versions.updateOne(filter, change, { session })).matchedCount) throw new Superseded();

        await extractions.insertMany(records, { session });
      }));
    }

    try {
      if (version.extractionConfigVersion && version.extractionConfigVersion !== configVersion) throw new IngestionError('EXTRACTION_FAILED');

      const saved = await extractions.find(key).sort({ segmentIndex: 1 }).toArray();

      if (saved.some((record, i) => record.segmentIndex !== i || record.configVersion !== configVersion || !record.complete)) {
        throw new IngestionError('EXTRACTION_FAILED');
      }

      async function save(segments: PreparedSegment[]) {
        const now = new Date();

        const records = segments.map((segment): ExtractionRecord => ({
          ...key, ...segment, _id: new ObjectId(), configVersion, complete: true, warnings: [], createdAt: now, updatedAt: now,
        }));

        if (saved.length + records.length > 10_000 || records.some((record) => BSON.calculateObjectSize(record) > 2_000_000)) {
          throw new IngestionError('INDEX_TOO_LARGE');
        }

        await checkpoint({ extractionConfigVersion: configVersion }, records);

        saved.push(...records);
      }

      if (!version.extractionDone) {
        let original: Awaited<ReturnType<typeof readOriginal>>;

        try {
          original = await readOriginal(version, true);
        } catch {
          throw new IngestionError('VERIFY_UNAVAILABLE', true);
        }

        if (original.outcome !== 'verified' || !original.bytes) {
          throw new IngestionError(original.outcome === 'missing' ? 'ORIGINAL_MISSING' : 'INTEGRITY_MISMATCH');
        }

        // Preserve the wait start across reservations until a durable batch makes progress.
        if (!(await versions.updateOne(filter, { $set: { stage: 'extracting' } })).matchedCount) throw new Superseded();

        if (version.mimeType === 'application/pdf') {
          const document = await loadOriginalPdf(original.bytes);

          const pageCount = document.getPageCount();

          let count = pdf.batchSize;

          while (saved.length < pageCount) {
            const offset = saved.length;

            count = Math.min(count, pageCount - offset);

            try {
              await save(await pdf.extract(await pdfBatch(document, offset, count), offset, count, precedingContext(saved)));
            } catch (error) {
              if (!(error instanceof SplitPdfBatch)) throw error;

              if (count === 1) throw new IngestionError('INDEX_TOO_LARGE');

              count = Math.floor(count / 2);
            }
          }
        } else {
          const segments: PreparedSegment[] = [];

          const segmentLimit = saved.length;

          for (const segment of prepareText(original.bytes.toString('utf8'), version.mimeType === 'text/markdown')) {
            if (segment.segmentIndex < segmentLimit) continue;

            segments.push(segment);

            if (segments.length === 16) await save(segments.splice(0));
          }

          if (segments.length) await save(segments);
        }

        await checkpoint({ extractionDone: true, extractionConfigVersion: configVersion, stage: 'indexing' });
      }

      const batches = [];

      let count = 0;

      for (const batch of indexBatches(saved)) {
        count += batch.length;

        if (count > 10_000) throw new IngestionError('INDEX_TOO_LARGE');

        batches.push(batch);
      }

      if (!count) throw new IngestionError('NO_READABLE_CONTENT');

      const { host } = await index.describe();

      if (version.indexTarget && version.indexTarget !== host) throw new IngestionError('INDEX_UNAVAILABLE');

      if (!version.indexTarget) await checkpoint({ indexTarget: host });

      for (const [batchNumber, batch] of batches.entries()) {
        const finished = batchNumber + 1;

        if (finished <= (version.indexedBatches ?? 0)) continue;

        const batchKey = `${version._id}-b${batchNumber}`;

        if (finished > (version.upsertedBatches ?? 0)) {
          // Deletion cancels the version and waits for any already-started write.
          if (!(await versions.updateOne(filter, {
            $max: { indexWriteUntil: new Date(Date.now() + 120_000) },
          })).matchedCount) throw new Superseded();

          await index.upsert(version.userId, batch, batchKey);

          await checkpoint({ upsertedBatches: finished });
        }

        const batchFilter = { versionId: { $eq: version._id.toHexString() }, batchKey: { $eq: batchKey } };

        let visible = false;

        for (let attempt = 0; attempt < 3 && !visible; attempt += 1) {
          if (attempt) await new Promise((resolve) => setTimeout(resolve, 750));

          const ids = new Set((await index.search(version.userId, batch[0].chunk_text.slice(0, 200), batchFilter, batch.length)).map((hit) => hit._id));

          visible = batch.every((chunk) => ids.has(chunk._id));
        }

        if (!visible) throw new IngestionError('INDEX_UNAVAILABLE', true);

        await checkpoint({ indexedBatches: finished });
      }

      await client.withSession((session) => session.withTransaction(async () => {
        const now = new Date();

        const previous = await documents.findOneAndUpdate(pending, {
          $set: { activeVersionId: version._id, updatedAt: now }, $unset: { pendingVersionId: '' },
        }, { session, returnDocument: 'before' });

        if (!previous) throw new Superseded();

        const readied = await versions.updateOne(filter, {
          $set: { status: 'READY', updatedAt: now },
          $unset: { processingToken: '', nextReconcileAt: '', stage: '', throttledSince: '', retryAt: '' },
        }, { session });

        if (!readied.matchedCount) throw new Superseded();

        if (previous.activeVersionId) {
          await versions.updateOne({
            ...owner, _id: previous.activeVersionId, status: 'READY',
          }, { $set: { status: 'SUPERSEDED', updatedAt: now, purgeAfter: now } }, { session });
        }
      }));
    } catch (error) {
      if (error instanceof Superseded) return;

      throw error;
    }
  };
}

export type Ingest = ReturnType<typeof createIngestion>;
