# Architecture
## Agreed stack
Next.js App Router, TypeScript, Tailwind CSS and shadcn/ui for the frontend. Express and independently running BullMQ workers use TypeScript in the server package. Providers are MongoDB Atlas, Clerk, Backblaze B2 private object storage, Upstash Redis, Pinecone integrated inference and the OpenAI API. LangChain.js calls OpenAI for PDF extraction, chat query rewrites, and answers. The native Pinecone SDK handles integrated indexing and search. Zod validates model output and API contracts.

## Repository layout

- `frontend/` contains the web package and its own `.env.local`.
- `server/` contains the HTTP process entry point at `src/server.ts`, the Express factory at `src/http/app.ts`, configuration at `src/config/env.ts` and the BullMQ worker at `src/workers/index.ts`. The separate processes use the server-only `.env`. Phase 0 probes live under `server/phase0/`.
- `packages/shared/` holds shared types and validation schemas as needed.
- `docs/` holds architecture and development documentation.

The root contains one Git repository and the npm workspace configuration and lockfile. Each application package carries its own `.env.example`.

## Flow
Browser -> Clerk -> authenticated Express -> MongoDB/B2 -> BullMQ -> worker -> OpenAI -> MongoDB extraction checkpoints -> deterministic preparation -> Pinecone -> activate version. Chat -> Express -> scoped conversation history -> query rewrite -> Pinecone namespace + active version filter -> MongoDB evidence -> OpenAI -> citation validation -> persist and respond. Frontend polls status initially; no WebSocket needed. Non-streaming structured response first; streaming optional only if validation and stale-source checks remain safe.

MongoDB is authoritative for ownership, lifecycle and active versions. B2 holds the original bytes in a private bucket. The worker reads the exact B2 object version and verifies its size and SHA-256 before extracting evidence. Later source downloads use short-lived authorized links or proxy bytes. Pinecone holds the derived index with namespace and active version scoped to the verified user. Avoid shared public caches of private data.

## Reliability
Transient ingestion failures get five attempts with 10/20/40/80-second exponential backoff. Missing objects and checksum mismatches fail immediately. The worker reconciles interrupted uploads, old verified versions, and queue failures. The job ID identifies the version and retry generation. The worker checkpoints extraction, upserts and visibility checks separately. Local rate limits and provider throttling use delayed jobs and keep the same attempt. Search reads current active versions from MongoDB before querying Pinecone and checks again against the database before returning results.

## Security and concurrency
Use verified Clerk userId in all user-owned queries, source links, chat and mutations; worker resolves authoritative owner from DB. Validate active version and ownership again after search and before response persistence. Replacement activates only after complete indexing and search visibility check; keep old version active during processing with clear UI warning, including on failure; confirm this interpretation with developer. Conditional DB updates prevent stale jobs activating versions. Serialize per-document mutation/worker writes or use durable fencing with cleanup/reconciliation; a mere pre-write state check is not enough to prevent deletion races. Deletion tombstone excludes data immediately; wait for in-flight writers to quiesce before final cleanup, retry failed cleanup, verify physical removal before claiming deleted. Redact/remove affected chat messages and derived context on delete; exclude stale assistant claims on replacement. Existing in-flight chat needs final active-source recheck; do not promise revocation of already delivered responses.

## Conversational chat context

The existing chat service now prepares validated recent messages, classifies intent through the rewrite call, and conditionally retrieves evidence. Application-owned social replies use the same idempotent transaction path. Grounded responses persist both visible citations and optional internal context-source dependencies so source lifecycle changes invalidate derived context. See rag-pipeline.md for budgets and prompts.
