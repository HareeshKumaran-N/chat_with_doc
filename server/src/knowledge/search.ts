import { documentIdSchema, knowledgeSearchSchema } from '@virallens/shared/api';
import { ObjectId } from 'mongodb';
import type { Db } from 'mongodb';
import { z } from 'zod';
import type { DocumentRecord, ExtractionRecord, VersionRecord } from '../db/models.ts';
import { ApiError } from '../http-errors.ts';
import { CapacityDelay } from './errors.ts';
import type { KnowledgeIndex } from './index.ts';

const indexedHit = z.object({
  _id: z.string(), versionId: documentIdSchema, extractionId: documentIdSchema,
  blockId: z.string(), chunk_text: z.string().trim().min(1).max(1600),
});

export function createKnowledgeSearch(db: Db, index: KnowledgeIndex, reserveSearch: (userId: string) => Promise<void>) {
  const documents = db.collection<DocumentRecord>('documents');

  const versions = db.collection<VersionRecord>('document_versions');

  const extractions = db.collection<ExtractionRecord>('extractions');

  async function retrieve(userId: string, query: string) {
    try {
      await reserveSearch(userId);

      const scope = { userId, lifecycle: 'ACTIVE' as const };

      const owners = await documents.find({ ...scope, activeVersionId: { $exists: true } }).toArray();

      if (!owners.length) return { matches: [] };

      const { host } = await index.describe();

      const ready = await versions.find({
        userId, status: 'READY', indexTarget: host, _id: { $in: owners.flatMap((document) => document.activeVersionId ?? []) },
      }).toArray();

      const available = new Map(ready.map((version) => [version._id.toHexString(), version.documentId.toHexString()]));

      if (!available.size) return { matches: [] };

      const results = await index.search(userId, query, { versionId: { $in: [...available.keys()] } }, 8);

      const hits = results.flatMap((result) => {
        const parsed = indexedHit.safeParse(result);

        return parsed.success && available.has(parsed.data.versionId) ? [parsed.data] : [];
      });

      const evidence = await extractions.find({ userId, complete: true, _id: { $in: hits.map((hit) => new ObjectId(hit.extractionId)) } }).toArray();

      const active = await documents.find({ ...scope, _id: { $in: owners.map((document) => document._id) } }).toArray();

      const byExtraction = new Map(evidence.map((record) => [record._id.toHexString(), record]));

      const byDocument = new Map(active.map((document) => [document._id.toHexString(), document]));

      return { matches: hits.flatMap((hit) => {
        const record = byExtraction.get(hit.extractionId);

        const documentId = available.get(hit.versionId)!;

        const document = byDocument.get(documentId);

        const block = record?.blocks.find((item) => item.blockId === hit.blockId);

        if (!record || !block || !document?.activeVersionId?.equals(hit.versionId) ||
          !record.documentId.equals(documentId) || !record.versionId.equals(hit.versionId) ||
          !hit._id.startsWith(`${hit.versionId}-${record.segmentIndex}-${hit.blockId}-`)) return [];

        const tableRows = block.type === 'table' ? block.rows.map((row) =>
          block.headers.map((header, column) => `${header.trim()}: ${(row[column] ?? '').trim()}`).join('\n')) : undefined;

        return [{
          documentId, versionId: hit.versionId, name: document.name, source: record.source, excerpt: hit.chunk_text,
          extractionId: hit.extractionId, blockId: hit.blockId,
          text: tableRows ? tableRows.join('\n\n') : block.type !== 'table' ? block.text.trim() : '',
          tableRows: tableRows ? [...tableRows.filter((row) => hit.chunk_text.includes(row)), ...tableRows.filter((row) => !hit.chunk_text.includes(row))] : undefined,
        }];
      }) };
    } catch (error) {
      if (error instanceof CapacityDelay) {
        throw new ApiError(429, 'SEARCH_BUSY', 'Search is temporarily limited. Try again shortly.', Math.max(1, Math.ceil((error.until - Date.now()) / 1000)));
      }

      throw new ApiError(503, 'SEARCH_UNAVAILABLE', 'Search is temporarily unavailable.');
    }
  }

  const search: KnowledgeSearch = async (userId, query) => {
    const { matches } = await retrieve(userId, query);

    return knowledgeSearchSchema.parse({ matches: matches.map(({ documentId, versionId, name, source, excerpt }) =>
      ({ documentId, versionId, name, source, excerpt })) });
  };

  return { search, retrieve };
}

export type KnowledgeSearch = (userId: string, query: string) => Promise<ReturnType<typeof knowledgeSearchSchema.parse>>;
export type KnowledgeRetrieval = ReturnType<typeof createKnowledgeSearch>['retrieve'];
