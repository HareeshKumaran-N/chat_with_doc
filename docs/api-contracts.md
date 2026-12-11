# Proposed API contracts
All endpoints except health require verified Clerk authentication; ownership checks for every referenced object. Shared Zod DTOs, consistent safe error shape `{code,message,requestId}`; no stack traces or document text in logs. Paths provisional.

| Method/path | Purpose |
|---|---|
| GET /health | Basic liveness, no secrets |
| GET /api/session | Verify a Clerk bearer session and return `{userId}` from its authenticated subject. Missing or invalid sessions return 401. |
| POST /api/documents | Multipart `file`, optional `name`, `description` and JSON-array `tags`. A UUID `Idempotency-Key` identifies repeated submissions. Returns 202 with the stored document/version status, including a retryable failure when enqueueing fails. |
| GET /api/documents | Owner-scoped list, newest ID first. Query `limit` defaults to 20 (maximum 50). Optional `cursor` takes the previous `nextCursor`. Returns `{ documents, nextCursor }`. |
| GET /api/documents/:id | Owner-scoped metadata and current version status. |
| POST /api/documents/:id/versions | Explicit replacement multipart; 202 |
| POST /api/documents/:id/versions/:versionId/retry | Requeue a stored or recoverable failed version, returning the updated summary with HTTP 202. Duplicate requests converge on the same job. |
| DELETE /api/documents/:id | Tombstone + schedule cleanup; 202; visible deletion status until complete |
| GET /api/documents/:id/versions/:versionId/source | Authorize source, return short-lived link or proxy bytes; reject deleted/unauthorized versions |
| POST /api/chats | Create conversation |
| GET /api/chats | List owned conversations |
| GET /api/chats/:id/messages | Paginated messages |
| POST /api/chats/:id/messages | Question, optional owned document IDs; answer/status/resolved citations |

Phase 2 document summaries include IDs, metadata, size, optional page count and active version, status, optional safe failure code, retry eligibility, and last update time. The server returns 404 for foreign IDs, 409 for conflicts or a full library, 413 for size or page limits, 415 for unsupported media, 422 for an invalid file, and 429 when upload concurrency is full. A storage write without durable confirmation returns 503, and the browser can repeat the same request with the same idempotency key. Poll statuses. Chat will start with non-streaming responses.
