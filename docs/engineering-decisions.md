# Decision log
Status labels: agreed = conversation decision; proposed = needs review; verify = requires live experiment. None implies implementation completed.

| Decision | Status | Rationale/trade-off |
|---|---|---|
| Single npm monorepo with separate frontend, API and worker processes | agreed | `frontend/` holds Next.js and `server/` holds Express and independently running workers. `packages/shared/` holds shared contracts. |
| MongoDB rather than DynamoDB/Postgres | agreed | Familiar flexible document model; cross-store consistency remains our responsibility |
| Clerk instead of custom passwords/JWT issuance | agreed | Commodity auth outsourced; authorization still ours |
| Backblaze B2 private storage | agreed | S3-compatible storage with a scoped application key |
| Upstash Redis + BullMQ | agreed | Managed Redis over TLS. Verify command usage against the plan. |
| OpenAI API | agreed | Paid API for native PDF extraction and chat; billing configured by developer; verify key and quota |
| OpenAI extraction/chat model IDs | verify | Select PDF-capable vision model supporting structured outputs; compare quality, latency and cost |
| Pinecone integrated embeddings/search | agreed | Avoid separate embedding service; model/config/limits verify |
| LangChain.js + native Pinecone SDK | agreed | Use right abstraction, no forced vector store wrapper |
| PDF/TXT/MD preparation | agreed | PDF primary; all formats preserve structure; deterministic parsing where possible |
| Structured extraction + deterministic chunks | agreed | Preserve evidence, reproducible normalization/rechunking; extraction itself remains fallible |
| Five-page batches | proposed | Manage output limits; sequential context and adaptive splitting |
| Mongo parent evidence + Pinecone semantic chunks | agreed direction | Search vs evidence separation; bounded expansion not exhaustive analytics |
| Five total attempts + DLQ | agreed direction | Backoff and replay; implementation details proposed |
| Version activation after indexing, old version until ready | proposed | Avoid downtime and partial index; explicitly notify user of pending/failed replacement |
| Async deletion with tombstone and writer coordination | proposed | Immediate logical exclusion, physical cleanup verified; no distributed transaction |
| No agents or LangGraph | agreed direction | Deterministic pipeline, fewer permissions and complexity |
| Query rewrite and structured citations | proposed | Handle follow-ups and validate source IDs; not guarantee factual grounding |
| Docker Compose, deployment optional | agreed direction | Reproducibility; Hosting/Nginx decision deferred |

Open: model IDs/quotas/privacy/retention, actual extraction/retrieval quality, token budgets, exact upload limits, reranking, chunks collection, deletion synchronization implementation, frontend streaming, deployment. Record new decisions with date, alternatives, evidence, consequences and developer approval where material.

## Phase 0 probes · 11 December 2026

- Use provider connections directly for the Phase 0 run. Upstash supports the Redis and BullMQ check over TLS. The developer removed the optional Redis-only Compose setup after the hosted check passed.
- Set native OpenAI PDF input to high detail for the synthetic feasibility probe. Default detail returned no readable evidence for the scanned page. High detail recovered that evidence and all four other expected spans in one run, with higher input token usage. Retest on varied scans before adopting the same setting for production. [Measured results](evaluation.md)
- Use the native Pinecone Documents API for the existing schema-based index. The SDK exposes the configured embedding on `schema.fields.chunk_text`. The successful live run used Pinecone's hosted `llama-text-embed-v2` model for both document and query text and verified cleanup in an isolated namespace. [Pinecone SDK migration](https://sdk.pinecone.io/typescript/documents/upgrading_v9-migration.html)

## Package manager before Phase 1

The developer chose npm to simplify setup for reviewers using Node.js. The three workspace paths are declared in the root package manifest, and `npm ci` installs from the root lockfile.

## Phase 1 application foundation

- The frontend sends a short-lived Clerk session token as a bearer credential. Express restricts CORS and Clerk authorized parties to `APP_ORIGIN`, accepts user session tokens, and derives the API identity from the verified subject.
- The server uses the existing native MongoDB driver with Zod model schemas. An explicit index command prepares Atlas separately from HTTP liveness and the worker process.
- The API and BullMQ worker start independently. The worker only handles synthetic connection checks on the foundation queue. Document job handlers enter in Phase 2.

## Phase 2 upload flow

- The upload is durable when B2 confirms the exact object version and MongoDB records it. A bounded worker reads that version and checks byte count and SHA-256. The dashboard displays **Awaiting indexing** after verification. Phase 3 owns search activation.
- The API reserves quota in a MongoDB transaction, and the upload key and request fingerprint make browser retries idempotent. MongoDB records unfinished work so the worker can recover interrupted uploads and queue requests.
- BullMQ job IDs identify a document version and retry generation. A manual retry after a terminal transient failure starts a new generation from private storage. A MongoDB outbox preserves terminal failures until they reach the dead-letter queue.

## Phase 3 knowledge base

- Use one concurrent ingestion job per BullMQ queue across worker processes. Upstash applies atomic per-provider request and estimated token windows. Capacity delays preserve the BullMQ retry count. An operation that goes 30 minutes without progress because of capacity limits fails with a retryable status. Exhausted provider quota fails immediately with an explicit status. [BullMQ delayed jobs](https://docs.bullmq.io/patterns/process-step-jobs)
- Use high-detail OpenAI PDF batches with a maximum of five pages, carrying the last section and preceding table headers across batches. Split on size or output limits. Parse TXT and explicit Markdown structures locally and keep ambiguous layouts as literal text with their line ranges.
- Use Pinecone's integrated embedding and stable chunk IDs. Record upsert confirmation and semantic visibility separately in MongoDB. Activate the pending version in a MongoDB transaction only after all expected IDs appear in semantic search. Pin the index host on the version so changing index configuration requires reindexing.

## Phase 4 grounded chat

- Reuse owner-scoped Pinecone search and expand small passages from MongoDB. Put evidence from distinct retrieved documents first. The OpenAI Responses API uses bounded structured calls for rewriting and answering with the installed SDK. Rewriting sees the last three user questions. The answer model receives the current question, the rewrite, and the current evidence. [OpenAI Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs)
- Require an exact supplied quote for each citation, resolve citation numbers server-side, and abstain if any claim omits support or proposes an unknown source. Exact quote checks verify provenance. Semantic factual support remains a separate evaluation criterion.
- Persist a user and assistant message together after verifying the supplied sources are still active. A per-conversation revision handles concurrent writes. The private-source route serves the checked original as an attachment after checking tenancy, lifecycle, and active version.
- Limit an owner to six new turn attempts per minute and share the provider-wide OpenAI budgets with ingestion. The assistant response is non-streaming.

## LangChain model calls

- Use the pinned LangChain OpenAI adapter for PDF extraction, question rewrites, and chat answers. Keep page validation, citation checks, retry budgets, and Pinecone retrieval in the application. The Phase 0 probe keeps the direct OpenAI SDK as an independent reference.
- Send the native high-detail PDF block and preserve incomplete response status before LangChain parses JSON. The ingestion worker uses that status to split the batch. Provider tracing and verbose prompt logging are disabled for document traffic.

## Phase 5 document replacement

- A replacement reserves a new immutable version for the existing document and keeps its metadata. The request key identifies a retry, and a second in-progress replacement returns a conflict. The worker switches the active version and marks the old one superseded in one MongoDB transaction after Pinecone visibility checks. Superseded versions enter background cleanup.

## Phase 5 document deletion

- Tombstone first so search, source downloads, and chat history stop serving the affected version immediately. Per-version deadlines cover outstanding writes that may have reached the provider even when the client timed out. Cleanup reconciles cancelled and superseded versions and retries until external data is absent.
- Citation persistence writes a revision to each supplied source in the same transaction. A simultaneous deletion or replacement modifies the document row and forces MongoDB to retry the citation check. Cleanup overwrites affected assistant answers. User-authored messages remain in the conversation.
- B2 cleanup lists and removes exact object versions, including a stored upload whose response was lost. Pinecone cleanup uses the saved index host, the owner namespace, and the version filter. [Backblaze version listing](https://www.backblaze.com/apidocs/s3-list-object-versions) · [Pinecone Documents SDK](https://sdk.pinecone.io/typescript/classes/Documents.html)

## Phase 6 interface

- Organize the workspace around the document library and conversation. Use system typography, light layered surfaces, a restrained blue accent, and quick press feedback with a reduced-motion alternative. Cite evidence next to the answer and give destructive actions a confirmation dialog.
- Adapt the shadcn/ui Message and Bubble primitives to the existing frontend. Conversations, document mutations, and source authorization continue through the Express API. [shadcn Chat pattern](https://ui.shadcn.com/docs/ai-elements/radix/chat)

- Use a single system sans-serif stack with separate type scales for display and workspace headings. Share the same surface, text, action, focus, success, and error tokens across Tailwind styles and Clerk's appearance settings.

- Adopt the tweakcn Notebook palette and typography across the app. Merge the registry's light and dark values into the shared theme and preserve the existing layout and DotGrid. Next.js self-hosts Architects Daughter and Fira Code. [Notebook registry](https://tweakcn.com/r/themes/notebook.json)

- Use shadcn Message Scroller with a fixed-height transcript and a separate composer. Group citation controls by file version and retain the individual evidence in the source panel. Stream the saved, validated answer to the browser in small chunks using the existing authenticated chat endpoint. [shadcn Chat](https://ui.shadcn.com/docs/ai-elements/radix/chat)

## Conversational RAG refinement

- Preserve the developer-provided master prompt verbatim and centralize routing and output instructions under server/src/chat/prompts/. Reuse the existing structured rewrite call for intent classification. Application-owned social replies avoid both retrieval cost and uncited factual model output.
- Keep recent context to 12 messages and 2,000 tokens, with a separate 6,000-token evidence budget. Use the declared js-tiktoken dependency and o200k_base encoding on serialized inputs. Provider usage can differ from these local estimates. Reserve schema, instruction and output overhead and reject incompatible startup budgets.
- Expand existing parent blocks at retrieval time, keeping complete sentences and table rows. Keep topK at eight and distinguish parent-block coverage from exhaustive document coverage.
- Keep the public message statuses. Internal typed answer parts support partial answers and cited interpretations. Limitations and clarifications render application-owned prose with optional exact current-question excerpts. This trades expressive freedom in uncited text for a bounded path that cannot emit arbitrary factual claims.
- Persist optional contextSources for history-dependent answers and extend active checks, transaction fencing and cleanup. Exact quotes establish provenance, while semantic entailment and routing correctness remain evaluation concerns.
