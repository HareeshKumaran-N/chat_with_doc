# Progress

## Phase 0 · 10 December 2026

- Restored the documentation to filenames matching the contents and added the root project README. The misnamed `docs/env.example` contained this progress log.
- Initialized the root Git repository and pnpm workspace. Added separate environment templates and a local Compose Redis service.
- Installed the Phase 0 dependencies and generated the pnpm lockfile. TypeScript checks and the credential-free fixture checks passed. All six synthetic PDF pages were rendered and reviewed, including the scanned image, financial table and continuation page.
- Added Redis/BullMQ, MongoDB, Clerk and Backblaze B2 probes. Added the OpenAI PDF extraction and Pinecone retrieval experiment with repeatable fixture expectations and usage reporting.
- The developer confirmed OpenAI billing. The first live RAG and infrastructure commands stopped at the missing-configuration checks.

## Phase 0 · 11 December 2026

- Clerk, MongoDB Atlas and the B2 upload, download and version-deletion probe passed. The local server environment now uses the standard TLS Atlas URI because Node's SRV lookup failed on this machine, and the B2 signing region matches its S3 endpoint.
- OpenAI returned all five expected evidence spans with high-detail PDF input. The measured results are in [evaluation.md](evaluation.md).
- The Pinecone console showed that the configured index embeds `chunk_text` through its Documents API schema. Upgraded the SDK and migrated the probe to that API. Pinecone returned the expected original page and evidence at rank 1 for all five cases. The probe verified that all 18 fixture documents were removed.
- Ran the Upstash BullMQ probe over TLS after switching the local connection URL to `rediss://`. The temporary job completed, and the probe removed its queue. Docker was not used.

The Phase 0 exit criterion passed. The results are ready for developer review before Phase 1. [Evaluation results](evaluation.md)

### npm workspace migration

- Moved the workspace definitions into the root `package.json`, generated `package-lock.json`, and updated the root scripts and setup instructions. All direct dependency versions matched the prior lockfile.
- Verified a clean `npm ci`, TypeScript, local fixtures, all four live infrastructure probes, and rank-1 retrieval for all five RAG cases. Pinecone confirmed cleanup of all 17 fixture documents from this run.
- Removed the optional Redis-only Compose file. The setup instructions use the verified Upstash connection.

## Phase 1 · Foundation

- Added the Next.js workspace shell, Clerk routes and the browser session check against Express. `GET /health` is public, and `GET /api/session` returns the verified Clerk subject.
- Applied ownership, uniqueness and citation-invalidation indexes to the `virallens` database in Atlas. Validated the independent worker process with a synthetic BullMQ job over Upstash and removed the temporary queue.
- The live browser test verified the signed-out redirect, Clerk development signup, and the signed-in response from Express. The live API returned 401 without a session. Type checking, lint, API tests, production build and the Phase 0 local fixtures passed.

Phase 1 passed its exit criterion and is ready for developer review. Phase 2 starts with the upload flow. [Development plan](development-plan.md)

## Phase 2 · Document upload

- Added authenticated multipart upload, owner-scoped pagination and status, and retry from the stored original. Atlas transactions enforce the upload quota under concurrent submissions. Exact B2 object versions are tracked with SHA-256 checksums.
- The independent BullMQ worker verifies originals and reports **Awaiting indexing**. MongoDB records enqueue failures and reconciles interrupted uploads. Transient failures get five attempts before their dead-letter entry, and manual retry starts a new generation.
- A signed-in browser uploaded PDF, TXT, and Markdown fixtures. Each reached **Awaiting indexing**, denied anonymous B2 reads, and kept its active version unset. The browser recovered a simulated terminal failure with **Retry**. Separate Atlas integration tests verified contention, idempotency, ownership and recovery. The isolated smoke resources were removed.

Phase 2 passed its exit criterion and is ready for developer review. Phase 3 starts with extraction and indexing. [Evaluation results](evaluation.md)

## Phase 3 · Knowledge base engine

- The independent BullMQ worker verifies the original, checkpoints extraction and Pinecone indexing, then atomically marks the version ready. It also resumes Phase 2 uploads left in **Awaiting indexing**.
- PDF uses OpenAI's native high-detail extraction with original page numbers. TXT and Markdown use local preparation with line spans. Signed-in search returns excerpts from the owner's active versions. The dashboard shows extraction, indexing, and provider capacity waits.
- A live browser uploaded all three formats through the normal flow. All reached **Ready** and the API returned the expected PDF evidence and text line references. An isolated Atlas test verified checkpoint recovery, delayed capacity, visibility gating and tenant isolation.

Phase 3 passed its exit criterion and is ready for developer review. [Evaluation results](evaluation.md)

## Phase 4 · Grounded chat

- Added owner-scoped conversations, paginated message history, and follow-up query rewriting. A retried turn with the same request UUID returns the saved exchange.
- The dashboard displays cited answers or an abstention. Citation buttons show a supporting quote and its page or line range, with an authenticated download of the stored original.
- The isolated Atlas test verified duplicate turn handling, private source and history access, and suppression of an answer when a source became unavailable during generation. It also checked that earlier history no longer exposes the invalidated answer.
- The signed-in browser verified cross-document answers, a contextual follow-up, abstention, saved history, and PDF downloads from a citation.

Phase 4 passed its exit criterion and is ready for developer review. [Evaluation results](evaluation.md)

### Server readability pass

- Renamed the HTTP entry point to `server.ts` and moved environment validation and Express assembly to `config/` and `http/`.
- Extracted Clerk session verification and HTTP error handling into middleware. Named the feature routers and clarified the chat helpers for pagination, ownership, and retries.
- Added a server lint rule for consistent line breaks between call arguments and documented how the local environment files are used.
- Type checking and all 18 tests passed. The startup smoke reached `/health`, confirmed that unauthenticated chat returned 401, and observed the document worker become ready.

### LangChain integration

- PDF extraction, follow-up rewriting, and chat answers now use LangChain's OpenAI adapter. The existing provider, checkpoint format, and citation validation are preserved.
- Verified all five live synthetic PDF evidence cases and the live chat rewrite, cited answer, and abstention checks. The direct SDK still runs the Phase 0 comparison probe. [Evaluation results](evaluation.md)

## Phase 5 · Document lifecycle

- Started with the replacement API. It reuses upload validation and queues a new immutable version while search and source downloads continue using the current version. The worker swaps versions after verifying index visibility.
- Replacement and deletion passed the HTTP tests and both integration suites on a temporary local MongoDB replica set. The configured Atlas cluster was unreachable, so the Atlas-hosted rerun remains unverified.
- Added deletion tombstones and worker cleanup of originals, search records, jobs, extractions, and assistant citations. Separate live provider checks verified scoped cleanup in B2, Pinecone, and Upstash.

Phase 5 is ready for review. Phase 6 adds the document management controls and polishes chat. [Evaluation results](evaluation.md)

## Phase 6 · Interface polish

- Redesigned the welcome screen and workspace using Apple-inspired typography, restrained color and motion, and a responsive library and chat layout.
- Added replacement and deletion dialogs, visible retry and replacement states, and chat evidence built on the shadcn Message and Bubble patterns.
- Lint, production build, and all 22 automated tests passed. A signed-in browser smoke passed for the document and chat controls using mocked API responses. [Evaluation results](evaluation.md)

- The free React Bits DotGrid is mounted once in the frontend root layout. It uses theme colors, gentle desktop pointer feedback, and a static fallback for touch, reduced motion, and unavailable WebGL. A Chromium smoke test verified these paths and checked the shared background on the landing, sign-in, and authenticated dashboard screens. Dashboard document and chat responses were mocked.

- Unified the landing, dashboard, and Clerk appearance around shared color tokens and separate heading scales within the same system font stack. Frontend lint, the production build, contrast checks on the primary text and control pairs, and the responsive browser smoke passed.

- Added Enter-to-send, grouped source evidence, a fixed-height scrollable transcript, and progressive delivery of checked answers. The landing page shows one action based on the Clerk session, with a borderless header. The endpoint regression and a signed-in Chromium run with synthetic stream frames passed.

- Moved the signed-in Clerk avatar to the shared navbar and gave compact chat controls Lucide icons with accessible labels. The transcript follows streamed replies at the latest message and offers a jump back after scrolling into history.

### MongoDB connection regression

- With the installed MongoDB driver, overlapping reads against an unreachable address reproduced both `MongoServerSelectionError` and `MongoTopologyClosedError`. Document and chat routes now wait for one shared initial connection attempt. A failed attempt can be retried by a later request, and known connection failures return a safe 503.
- The configured Atlas ping still fails. A separate probe found a TLS handshake alert from each of the three configured members. Local tests exercise the API response and recovery using a simulated outage.

## Phase 7 · Evaluation in progress

- Atlas connectivity and both isolated regression suites passed. The live model passed three of four supplied-evidence cases on the first run. The conflict case passed with the two relevant excerpts on a narrower rerun. [Evaluation results](evaluation.md)
- Upload, indexing and chat checks will use files supplied by the developer in their signed-in workspace.

### Conversational RAG refinement

- Added both-role recent history, capped at 12 messages and 2,000 tokens by default, with active-version filtering before model use. Routing and generation both receive the selected context.
- Extended the rewrite call with intent classification. Application-owned greetings, acknowledgements, capability replies and redirects bypass retrieval. Document, analytical, follow-up and uncertain requests keep the existing RAG path.
- Preserved the supplied master prompt verbatim in the dedicated chat prompts directory. Internal answer parts support partial findings, cited interpretations and bounded clarifications. Exact citation validation and the public JSON/NDJSON contracts remain in place.
- Replaced byte truncation with a configurable 6,000-token evidence budget, whole sentences and labelled rows, parent-table expansion and explicit coverage. Pinecone topK remains eight.
- Added optional contextSources dependencies to saved assistant messages. Transaction fencing, history, replay and lifecycle cleanup cover these dependencies as well as citations. Existing stored records need no backfill. The existing index setup adds the context-source lookup index when rerun.
- Both isolated Atlas suites and bounded synthetic OpenAI checks passed. See evaluation.md for the initial restricted-network failures, corrected smoke assertion and remaining semantic-grounding limits. This slice is ready for developer review after local checks.

## Local launcher

After credentials and indexes are configured, `npm run dev` starts the frontend, API and worker. A Windows smoke run returned HTTP 200 for the frontend and API health endpoint and logged worker readiness. Worker reconciliation reported a retry; the smoke run did not exercise ingestion. Ctrl+C stopped the group, and an invalid API configuration stopped the other processes with a nonzero launcher exit.
