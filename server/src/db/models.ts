import { documentFailureSchema, documentSourceSchema, documentStatusSchema, processingStageSchema, userIdSchema } from '@virallens/shared/api';
import { ObjectId } from 'mongodb';
import type { IndexDescription } from 'mongodb';
import { z } from 'zod';

const id = z.instanceof(ObjectId);

const owned = { _id: id, userId: userIdSchema, createdAt: z.date(), updatedAt: z.date() };

const positiveInteger = z.number().int().positive();

const source = documentSourceSchema;

const block = z.discriminatedUnion('type', [
  z.strictObject({ blockId: z.string(), type: z.enum(['heading', 'paragraph']), text: z.string() }),
  z.strictObject({ blockId: z.string(), type: z.literal('table'), headers: z.array(z.string()), rows: z.array(z.array(z.string())) }),
]);

export const documentSchema = z.strictObject({
  ...owned,
  name: z.string().min(1),
  description: z.string().optional(),
  tags: z.array(z.string()),
  lifecycle: z.enum(['ACTIVE', 'DELETING', 'DELETED']),
  activeVersionId: id.optional(),
  pendingVersionId: id.optional(),
  uploadKey: z.uuid().optional(),
  uploadFingerprint: z.string().optional(),
  deletionRequestedAt: z.date().optional(),
  deleteCheckAt: z.date().optional(),
  deletedAt: z.date().optional(),
  evidenceRevision: z.number().int().nonnegative().optional(),
});

export const versionSchema = z.strictObject({
  ...owned,
  documentId: id,
  versionNumber: positiveInteger,
  replacementKey: z.uuid().optional(),
  replacementFingerprint: z.string().optional(),
  objectKey: z.string().min(1),
  originalFilename: z.string().min(1),
  mimeType: z.enum(['application/pdf', 'text/plain', 'text/markdown']),
  byteSize: positiveInteger,
  pageCount: positiveInteger.optional(),
  status: documentStatusSchema,
  stage: processingStageSchema.optional(),
  progress: z.number().min(0).max(100).optional(),
  safeErrorCode: z.string().optional(),
  attempts: z.number().int().nonnegative(),
  extractionConfigVersion: z.string().optional(),
  sha256: z.string().optional(),
  objectVersionId: z.string().optional(),
  generation: z.number().int().nonnegative().optional(),
  uploadLease: z.strictObject({ token: z.uuid(), until: z.date() }).optional(),
  nextReconcileAt: z.date().optional(),
  failure: documentFailureSchema.optional(),
  processingToken: z.uuid().optional(),
  retryAt: z.date().optional(),
  throttledSince: z.date().optional(),
  indexedBatches: z.number().int().nonnegative().optional(),
  upsertedBatches: z.number().int().nonnegative().optional(),
  extractionDone: z.boolean().optional(),
  indexTarget: z.string().optional(),
  purgeAfter: z.date().optional(),
  purgedAt: z.date().optional(),
  indexWriteUntil: z.date().optional(),
  queueWriteUntil: z.date().optional(),
});

export type DocumentRecord = z.infer<typeof documentSchema>;

export type VersionRecord = z.infer<typeof versionSchema>;

export const extractionSchema = z.strictObject({
  ...owned,
  documentId: id,
  versionId: id,
  segmentIndex: z.number().int().nonnegative(),
  source,
  blocks: z.array(block),
  configVersion: z.string().min(1),
  complete: z.boolean(),
  warnings: z.array(z.string()),
});

export type ExtractionRecord = z.infer<typeof extractionSchema>;

export const conversationSchema = z.strictObject({ ...owned, title: z.string().min(1), revision: z.number().int().nonnegative() });

export const messageSchema = z.strictObject({
  ...owned,
  conversationId: id,
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  status: z.enum(['complete', 'abstained']),
  requestId: z.uuid(),
  ordinal: z.number().int().nonnegative(),
  citations: z.array(z.strictObject({
    number: positiveInteger, documentId: id, versionId: id, extractionId: id, blockId: z.string(),
    name: z.string(), source, quote: z.string().min(1),
  })),
  invalidatedAt: z.date().optional(),
  contextSources: z.array(z.strictObject({ documentId: id, versionId: id })).optional(),
});

export type ConversationRecord = z.infer<typeof conversationSchema>;
export type MessageRecord = z.infer<typeof messageSchema>;

export const collectionIndexes: Record<string, IndexDescription[]> = {
  documents: [
    { key: { userId: 1, lifecycle: 1 } },
    { key: { userId: 1, lifecycle: 1, _id: -1 } },
    { key: { lifecycle: 1, deleteCheckAt: 1 } },
    { key: { userId: 1, uploadKey: 1 }, unique: true, partialFilterExpression: { uploadKey: { $exists: true } } },
  ],
  document_versions: [
    { key: { userId: 1, documentId: 1, versionNumber: -1 } },
    { key: { documentId: 1, versionNumber: 1 }, unique: true },
    { key: { documentId: 1, replacementKey: 1 }, unique: true, partialFilterExpression: { replacementKey: { $exists: true } } },
    { key: { nextReconcileAt: 1 } },
    { key: { status: 1 } },
    { key: { purgeAfter: 1 } },
  ],
  extractions: [
    { key: { userId: 1, versionId: 1, segmentIndex: 1 } },
    { key: { versionId: 1, segmentIndex: 1 }, unique: true },
  ],
  conversations: [{ key: { userId: 1, updatedAt: -1 } }, { key: { userId: 1, _id: -1 } }],
  messages: [
    { key: { userId: 1, conversationId: 1, createdAt: 1 } },
    { key: { userId: 1, 'citations.versionId': 1 } },
    { key: { userId: 1, 'citations.documentId': 1 } },
    { key: { userId: 1, 'contextSources.versionId': 1 } },
    { key: { userId: 1, conversationId: 1, ordinal: -1 }, unique: true, partialFilterExpression: { ordinal: { $exists: true } } },
    { key: { userId: 1, conversationId: 1, requestId: 1, role: 1 }, unique: true, partialFilterExpression: { requestId: { $exists: true } } },
  ],
  document_dead_letters: [{ key: { dueAt: 1 } }],
};
