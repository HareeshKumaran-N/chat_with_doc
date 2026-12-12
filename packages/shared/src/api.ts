import { z } from 'zod';

export const userIdSchema = z.string().regex(/^user_[A-Za-z0-9]+$/);
export const sessionSchema = z.strictObject({ userId: userIdSchema });
export const apiErrorSchema = z.strictObject({
  code: z.enum([
    'UNAUTHENTICATED', 'NOT_FOUND', 'INTERNAL_ERROR', 'INVALID_REQUEST', 'UPLOAD_TOO_LARGE',
    'UNSUPPORTED_MEDIA', 'INVALID_DOCUMENT', 'DOCUMENT_LIMIT', 'CONFLICT', 'UPLOAD_IN_PROGRESS',
    'UPLOAD_BUSY', 'STORAGE_UNAVAILABLE', 'SEARCH_BUSY', 'SEARCH_UNAVAILABLE', 'CHAT_BUSY', 'CHAT_UNAVAILABLE',
    'DATABASE_UNAVAILABLE',
  ]),
  message: z.string(),
  requestId: z.uuid(),
});

export const documentIdSchema = z.string().regex(/^[a-f0-9]{24}$/);

export const documentDeletionSchema = z.strictObject({
  documentId: documentIdSchema, lifecycle: z.enum(['DELETING', 'DELETED']),
});

export const documentStatusSchema = z.enum([
  'UPLOADING', 'STORED', 'QUEUED', 'PROCESSING', 'AWAITING_INDEX', 'WAITING_CAPACITY', 'READY', 'FAILED', 'SUPERSEDED', 'CANCELLED',
]);

export const documentFailureSchema = z.enum([
  'ENQUEUE_FAILED', 'VERIFY_UNAVAILABLE', 'ORIGINAL_MISSING', 'INTEGRITY_MISMATCH',
  'EXTRACTION_FAILED', 'INDEX_UNAVAILABLE', 'NO_READABLE_CONTENT', 'INDEX_TOO_LARGE', 'PROVIDER_QUOTA', 'PROVIDER_BUSY',
]);

export const processingStageSchema = z.enum(['verifying', 'extracting', 'indexing']);

export const documentSourceSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('page'), pageNumber: z.number().int().positive() }),
  z.strictObject({
    kind: z.literal('lines'), lineStart: z.number().int().positive(), lineEnd: z.number().int().positive(),
  }).refine(({ lineStart, lineEnd }) => lineEnd >= lineStart),
]);

export const documentMetadataSchema = z.strictObject({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(1000).optional(),
  tags: z.array(z.string().trim().min(1).max(32)).max(10).default([]),
});

export const documentSummarySchema = z.strictObject({
  documentId: documentIdSchema,
  versionId: documentIdSchema,
  name: z.string(),
  description: z.string().optional(),
  tags: z.array(z.string()),
  originalFilename: z.string(),
  byteSize: z.number().int().positive(),
  pageCount: z.number().int().positive().optional(),
  activeVersionId: documentIdSchema.optional(),
  status: documentStatusSchema,
  retryable: z.boolean(),
  failure: documentFailureSchema.optional(),
  stage: processingStageSchema.optional(),
  retryAt: z.iso.datetime().optional(),
  updatedAt: z.iso.datetime(),
});

export const knowledgeSearchQuerySchema = z.strictObject({ q: z.string().trim().min(1).max(400) });

export const knowledgeSearchSchema = z.strictObject({
  matches: z.array(z.strictObject({
    documentId: documentIdSchema,
    versionId: documentIdSchema,
    name: z.string(),
    source: documentSourceSchema,
    excerpt: z.string().min(1),
  })),
});

export const documentListSchema = z.strictObject({
  documents: z.array(documentSummarySchema),
  nextCursor: documentIdSchema.nullable(),
});

export const documentListQuerySchema = z.strictObject({
  cursor: documentIdSchema.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const conversationSchema = z.strictObject({
  id: documentIdSchema, title: z.string(), updatedAt: z.iso.datetime(),
});
export const conversationListSchema = z.strictObject({
  conversations: z.array(conversationSchema), nextCursor: documentIdSchema.nullable(),
});
export const citationSchema = z.strictObject({
  number: z.number().int().positive(), documentId: documentIdSchema, versionId: documentIdSchema,
  name: z.string(), source: documentSourceSchema, quote: z.string().min(1),
});
export const chatMessageSchema = z.strictObject({
  id: documentIdSchema, role: z.enum(['user', 'assistant']), content: z.string(),
  status: z.enum(['complete', 'abstained', 'invalidated']), citations: z.array(citationSchema),
});
export const chatHistorySchema = z.strictObject({
  messages: z.array(chatMessageSchema), nextCursor: documentIdSchema.nullable(),
});
export const chatQuestionSchema = z.string().trim().min(1).max(400).refine((value) =>
  value.isWellFormed() &&
  Array.from(value).every((character) => character >= ' ' || character === '\n' || character === '\r' || character === '\t'));

export const chatTurnSchema = z.strictObject({ question: chatQuestionSchema, requestId: z.uuid() });
export const chatTurnResultSchema = z.strictObject({ user: chatMessageSchema, assistant: chatMessageSchema });

export const chatTurnStreamEventSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('delta'), text: z.string().min(1) }),
  z.strictObject({ type: z.literal('complete'), turn: chatTurnResultSchema }),
]);
