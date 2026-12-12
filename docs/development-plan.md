# Development plan
48-hour external deadline; aim for a working vertical slice in first day, protect remaining time for testing and submission. Estimates are rough effort, not guarantees. Do not wait for all infrastructure before writing local experiments; parallelize independent foundation tasks only with clear file ownership.

## Phase 0 — infrastructure + feasibility (first)
- [x] Set up the single root Git repository and npm workspace for `frontend/`, `server/`, and `packages/shared/`, with separate env templates.
- [x] OpenAI billing configured by developer.
- [x] Verify OpenAI key and extraction model access. Test upload, download and version deletion in Backblaze B2.
- [ ] Review OpenAI account balance, plan quotas, usage monitoring and retention settings.
- [x] Verify MongoDB Atlas and the Clerk development instance via the Phase 0 probes.
- [x] Verify the Pinecone Documents API index and complete a BullMQ job over the Upstash TLS connection.
- [ ] Review the Upstash plan's command allowance and measure idle worker usage before production.
- [x] Add standalone TypeScript probes and credential-free checks for synthetic PDF splitting, page mapping and table normalization.
- [x] Run the extraction portion of the live [Phase 0 experiment](phase-0.md) and record model ID, latency, token use, evidence and estimated cost.
- [x] Run the Pinecone portion of the live experiment and verify original page evidence for all five cases.
- Exit: actual successful extraction and search with cited page evidence; if not, resolve blocker before full ingestion implementation.

## Phase 1 — foundation (frontend and backend together)
- [x] Initialize Next.js, Tailwind CSS and shadcn/ui in `frontend/`. Set up Express and independent BullMQ process entry points in `server/`. Add shared schemas, app lint/typecheck/test scripts, environment validation and Redis connection configuration.
- [x] Clerk signup/signin, protected Next routes, API auth middleware, authenticated client, health endpoint.
- [x] Implement user-scoped data models and indexes, API error handling and safe logging.
- Exit: signed-in user calls protected Express endpoint; unauthenticated request rejected; typecheck passes.

## Phase 2 — upload vertical slice
- [x] PDF/TXT/MD validation and limits, metadata, private B2 storage, Mongo lifecycle, queue registration, deterministic job ID.
- [x] Document list, upload, status and retry UI with the independent storage-verification worker.
- [x] Five attempts/backoff, terminal failure/DLQ, manual retry, and enqueue failure recovery.
- Exit: user sees upload progress/state; failed job visible and recoverable; no cross-user listing.

## Phase 3 — knowledge base engine
- [x] Integrate OpenAI Responses API extraction, PDF batches, text/Markdown preparation, checkpoints, structured output validation and table continuation.
- [x] Implement deterministic chunking, stable IDs, Pinecone indexing, visibility checks and conditional activation.
- [x] Apply shared rate budgets, support checkpointed retries and exclude partial versions from search.
- Exit: unseen uploaded document searchable automatically, failure resumes without duplicate vectors.

## Phase 4 — chat vertical slice
- [x] Chat sessions and history, contextual rewrite, scoped active-version search, parent evidence, answer generation, abstention, and citation validation.
- [x] Dashboard chat with clickable evidence, authorized original downloads, and loading and error states.
- Exit: cross-document and follow-up questions work with sources; unsupported question abstains.

## Phase 5 — lifecycle and security hardening
- [x] Explicit replacement, active version swap, old vector cleanup, clear failure behavior.
- [x] Deletion tombstone, writer coordination, cleanup B2/Mongo/Pinecone/Redis, history invalidation, retry and verification.
- [x] Verify tenant isolation, token forgery rejection, document-instruction handling, stale sources, in-flight answer invalidation, writer leases, and rate-limit behavior.
- Exit: no stale/deleted/foreign content returned in tested scenarios; cleanup verifiable.

## Phase 6 — UX polish
- [x] Document management panel, replace/delete confirmation, retry feedback, chat sidebar, sources, responsive layout.
- Exit: reviewer can sign up and complete all main flows without instructions beyond README.

## Phase 7 — evaluation
- [ ] Run evaluation.md cases and automated tests, capture actual pass/fail, fix highest risks; repeat regression.
- Exit: critical tests pass or limitations explicitly disclosed; no invented results.

## Phase 8 — delivery
- [ ] Compose one-command startup after documented external credential setup and a clean checkout smoke test. Optional HTTPS deployment if time permits.
- [ ] README, AI prompts and actual AI mistake, meaningful commit history, demo video (happy path and one defended decision).
- Exit: reviewer can run app; README explains constraints, costs, risks, and setup. Verify no secrets in git.

Suggested cuts if behind: optional reranking, streaming, document filters, rich UI, hosted deployment, dedicated handwriting and analytics. Do not cut tenant isolation, version/deletion exclusion, source validation or honest abstention.
