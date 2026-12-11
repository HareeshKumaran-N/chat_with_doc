# Data models

The server defines Zod schemas for documents, versions, extractions, conversations, and messages. MongoDB entity IDs use ObjectId, and API IDs serialize as strings. The application database defaults to `virallens` and `npm run db:indexes` creates the indexes. All user-owned queries must include the Clerk subject verified by Express. The lifecycle fields below define the contracts for later phases.

- documents: _id, userId, name, description?, tags[], activeVersionId?, lifecycle (ACTIVE/DELETING/DELETED), pendingVersionId?, createdAt, updatedAt. Index userId+lifecycle. Explicit replace action, not filename guessing.
- document_versions: _id, userId, documentId, versionNumber, objectKey, objectVersionId?, sha256?, originalFilename, mimeType, byteSize, pageCount?, status (UPLOADING/STORED/QUEUED/PROCESSING/AWAITING_INDEX/READY/FAILED/SUPERSEDED/CANCELLED), failure?, attempts, generation, timestamps. Unique documentId+versionNumber. A lease protects upload recovery and a due timestamp lets the worker reconcile pending versions. Phase 3 activates a version after it is indexed.
- extractions: _id, userId, documentId, versionId, pageNumber or segment index, lineStart/lineEnd where applicable, blocks[], extraction model/schema/prompt version, completeness/warnings. Unique versionId+segment index; deterministic block IDs. Checkpoint validated batches. Raw extracted content is not ground truth; B2 original is ultimate source.
- chunks (optional): deterministic chunkId, userId, documentId, versionId, extraction/block/row references, chunkText, configuration version. Pinecone also stores text and references.
- conversations: _id, userId, title, timestamps. Index userId+updatedAt.
- messages: _id, userId, conversationId, role, content, citations (document/version/block/page/line references), status, createdAt, invalidatedAt?. Index conversationId+createdAt and source references for invalidation. Do not feed invalidated assistant messages into history; consider derived user content and disclose deletion limitations.
- document_quotas tracks per-owner reservations and stored documents. A transaction updates the quota with the document and version reservation. The later delete operation must release quota.
- document_dead_letters tracks terminal failures until the worker confirms delivery to BullMQ's dead-letter queue. Redis remains the job transport and MongoDB remains authoritative for status.

Use private object key `users/<userId>/documents/<documentId>/<versionId>.<ext>` with controlled identifiers. No client-specified keys. No raw file buffers in queue. Ensure deletion retries can still find all keys/IDs until cleanup is verified. Handle multiple replacements with conditional writes or reject overlapping operations for V1.
