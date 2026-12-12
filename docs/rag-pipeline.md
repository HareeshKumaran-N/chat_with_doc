# RAG pipeline
## Extraction
Worker receives documentId/versionId only, fetches authoritative metadata, downloads B2 object. Validate PDF integrity/page count, TXT encoding, Markdown size; reject unsupported/malformed/encrypted files with clear message. PDF split using pdf-lib into non-overlapping batches 1–5, 6–10, etc. Initial batch size 5, sequential to carry section/table headers; reduce dynamically on output truncation/byte/token limits. Send PDF batches as native input_file (base64 PDF bytes) to OpenAI Responses API using a verified PDF-capable vision model. Request schema-constrained JSON where supported; use store:false and avoid persistent provider file uploads where practical. Validate SDK interfaces and file/output limits. If using uploaded file IDs, explicitly delete temporary provider files. Alternative page rendering or model switch only after developer review. Validate real structured output capability; if unavailable parse JSON and validate with Zod, bounded repair/retry. Preserve original page numbers server-side using batch offsets; check every page covered, no duplicate/missing pages. Persist batch results before next call; checkpoint extraction version/prompt schema/model. Do not silently mark truncated or incomplete output ready.

TXT and Markdown are decoded as UTF-8 and retain their original one-based line ranges. Explicit Markdown headings and pipe tables use the local parser. Plain text, fenced code, and ambiguous tabular layouts are indexed as literal text.

## Output shape (proposed)
`{pages:[{pageNumber:6,blocks:[{type:'heading',text:'Leave policy'},{type:'paragraph',text:'...'}, {type:'table',headers:['Leave type','Annual limit'],rows:[['Sick','10 days']]}]}]}`. Extend with stable block IDs, section context, source line/page spans, unreadable markers, optional captions/footnotes and table continuation references. Preserve literal values, units, reading order, merged header meaning where possible. Do not invent missing values. Carry preceding table headers/section to next batch as untrusted context; do not blindly merge unrelated tables. Persist page records in MongoDB, not a huge single document. Zod validates structure, not factual fidelity.

## Deterministic normalization and chunking (agreed)
Convert structured blocks to searchable text. Chunks repeat the last section heading when available, express table rows as column-value pairs, and split long blocks at Unicode character boundaries. Every chunk is at most 1,600 UTF-8 bytes and has a stable version/segment/block/piece ID. MongoDB keeps the original extracted blocks. The worker rejects files that exceed 10,000 chunks or contain a checkpoint record above 2 MB.

## Pinecone
The configured Pinecone Documents API index applies `llama-text-embed-v2` to the stored `chunk_text` string field. A document can carry `_id`, `chunk_text`, `documentId`, `versionId`, `extractionId`, `blockId` and `pageNumber`. Derive the namespace from the verified owner. Use `index.documents.upsert` for writes and `index.documents.search` with an `embed` scoring clause on `chunk_text` for semantic search. Bound batches, retry idempotently and confirm visibility before activation. Keep source references in Pinecone and parent evidence in MongoDB. Consider reranking after baseline evaluation. The MongoDB chunks collection is optional. [Pinecone Documents SDK](https://sdk.pinecone.io/typescript/classes/Documents.html)

Phase 3 writes at most 32 chunks or 8,000 bytes of embedding text per batch. After upsert the worker checks that semantic search can see every expected ID using the version and batch filters. It records recoverable progress after each completed step. The search endpoint derives the allowed version IDs from MongoDB and verifies the source reference and current ownership again before returning results.

## Retrieval and generation
The API authenticates the caller and verifies conversation ownership. When there is history, a structured rewrite considers up to three prior user questions and produces a standalone query. Pinecone returns up to eight matches within the owner's active, ready versions. Small prose blocks can be expanded from MongoDB, while table evidence keeps the indexed label-value text. The generation prompt prioritizes distinct retrieved documents and bounds the evidence by serialized size. When retrieval returns no evidence, the API abstains without calling the answer model.

The answer call receives the current question, the rewrite and the evidence. Each supported claim must identify a supplied source and include an exact quote. The server validates the quote and assigns citation numbers and page or line references. It abstains if a required citation fails validation or supplied evidence has ceased to be active. Exact quote matching alone cannot establish that a cited passage supports the generated claim.

The answer model treats document excerpts and names as untrusted data. It is instructed to report conflicts in the provided evidence, abstain on unsupported questions, and avoid exhaustive calculations unless completeness is established. Chat uses scoped retrieval and provides no model tools. The client displays answers and evidence as plain text.

## OpenAI integration and cost controls
The production PDF and chat paths use LangChain's OpenAI adapter in Responses API mode with strict JSON Schema and `store: false`. Standard provider retention may still apply. The PDF path sends a native file block so the request keeps high-detail rendering. The API and worker log aggregate token usage. Configure the rate budgets in `server/.env` according to available provider capacity. API and worker processes using the same provider credentials should share the same `KB_RATE_LIMIT_SCOPE`.

| Limit | Default |
| --- | --- |
| OpenAI requests and estimated tokens per minute | 12 requests and 30,000 tokens |
| Pinecone requests and estimated embedding tokens per minute | 60 requests and 30,000 tokens |
| Search requests per signed-in user per minute | 10 |

Capacity exhaustion and temporary provider 429 responses delay the affected job until the window resets or the provider's `Retry-After` time. An operation may wait up to 30 minutes without a checkpoint before it fails with a retryable status. Billing or monthly quota exhaustion fails immediately. The rate settings express local budgets and account quotas can be lower. [OpenAI rate-limit guide](https://developers.openai.com/api/docs/guides/rate-limits) [Pinecone rate limits](https://docs.pinecone.io/reference/api/database-limits/rate-limits)
