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
