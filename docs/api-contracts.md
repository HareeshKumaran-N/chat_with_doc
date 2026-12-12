# Proposed API contracts
All endpoints except health require verified Clerk authentication; ownership checks for every referenced object. Shared Zod DTOs, consistent safe error shape `{code,message,requestId}`; no stack traces or document text in logs. Paths provisional.

Database connection failures in document and chat routes return 503 with `DATABASE_UNAVAILABLE`. The public health route reports HTTP process liveness.

| Method/path | Purpose |
|---|---|
| GET /health | Basic liveness, no secrets |
| GET /api/session | Verify a Clerk bearer session and return `{userId}` from its authenticated subject. Missing or invalid sessions return 401. |
| POST /api/documents | Multipart `file`, optional `name`, `description` and JSON-array `tags`. A UUID `Idempotency-Key` identifies repeated submissions. Returns 202 with the stored document/version status, including a retryable failure when enqueueing fails. |
| GET /api/documents | Owner-scoped list, newest ID first. Query `limit` defaults to 20 (maximum 50). Optional `cursor` takes the previous `nextCursor`. Returns `{ documents, nextCursor }`. |
| GET /api/documents/:id | Owner-scoped metadata and current version status. |
| POST /api/documents/search | Authenticated semantic retrieval. Send JSON `{ "q": "..." }` with 1–400 characters. Returns `{ matches: [{ documentId, versionId, name, source, excerpt }] }` with up to eight hits from owned, active, ready versions. |
| POST /api/documents/:id/versions | Upload a new file for an owned, ready document using multipart `file` and a UUID `Idempotency-Key`. Returns 202 with the pending version and current active version IDs. The document keeps its name, description, and tags. The active version stays available until the replacement becomes searchable. |
| POST /api/documents/:id/versions/:versionId/retry | Requeue a stored or recoverable failed version, returning the updated summary with HTTP 202. Duplicate requests converge on the same job. |
| DELETE /api/documents/:id | Tombstone an owned document immediately. Returns `202` with `{documentId, lifecycle:"DELETING"}`, or `200` with `"DELETED"` after verified cleanup. Repeating the request returns the current state. |
| GET /api/documents/:id/versions/:versionId/source | Authenticated attachment of the verified original. Foreign and inactive versions return 404. |
| POST /api/chats | Create an owned conversation and return HTTP 201. |
| GET /api/chats | List up to 20 owned conversations with optional `cursor` and returned `nextCursor`. |
| GET /api/chats/:id/messages | List the latest 20 owned messages in order. Use `cursor` to load earlier messages. |
| POST /api/chats/:id/messages | Send `{question, requestId}` with a UUID and up to 400 characters. Returns `{user, assistant}` with a status and resolved citations. A retry with the same UUID and question returns the saved turn. Simultaneous different turns may return 409. |

Phase 2 document summaries include IDs, metadata, size, optional page count and active version, status, optional safe failure code, retry eligibility, and last update time. The server returns 404 for foreign IDs, 409 for conflicts or a full library, 413 for size or page limits, 415 for unsupported media, 422 for an invalid file, and 429 when upload concurrency is full. A storage write without durable confirmation returns 503, and the browser can repeat the same request with the same idempotency key. Poll statuses. Chat will start with non-streaming responses.

Phase 3 adds an optional `stage` field (`verifying`, `extracting`, or `indexing`). `WAITING_CAPACITY` includes an ISO `retryAt` timestamp. Search sources use `{ kind: "page", pageNumber }` or `{ kind: "lines", lineStart, lineEnd }` with one-based coordinates. Search returns an empty array when there are no eligible versions or hits. `SEARCH_BUSY` returns 429 and `Retry-After`. `SEARCH_UNAVAILABLE` returns 503. Requests put query text in the body so it stays out of URL logs.

Chat citations include a number, document and version IDs, document name, source locator, and a quote. When a cited version is no longer active or ready, history returns an `invalidated` message with no derived answer text or citations. `CHAT_BUSY` returns 429 with `Retry-After`. `CHAT_UNAVAILABLE` returns 503. Provider errors leave the turn unsaved so the client can repeat the same request.

The chat turn endpoint accepts `Accept: application/x-ndjson` for progressive delivery. It validates citations, checks source access, and saves the turn before writing the first `delta` frame. A final `complete` frame contains the saved turn and its citations. The existing JSON response is the default. If a stream is interrupted, the browser keeps the draft and can retry with the same request ID.

Conversational routing preserves the chat request, response and NDJSON contracts. Greetings, acknowledgements, capability replies and redirects use complete with empty citations. Supported partial answers use complete and describe evidence gaps in their content. Unanswerable turns use abstained. History also returns invalidated when an internal context-source dependency becomes inactive. No routing or model-internal response fields are exposed to the client.
