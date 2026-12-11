# ViralLens

ViralLens is a take-home assessment for a private document collection with source-grounded chat. Phase 3 adds evidence extraction, indexing, and authenticated search.

| Path | Purpose |
| --- | --- |
| `frontend/` | Next.js, Tailwind CSS, shadcn/ui and Clerk. |
| `server/` | Express API, separate BullMQ worker entry point, MongoDB models and TypeScript Phase 0 probes. |
| `packages/shared/` | Shared session, document, search, and error validation schemas. |
| `docs/` | Requirements, architecture, engineering decisions, development plan and evaluation. |

The monorepo uses one Git repository and npm workspaces. OpenAI handles extraction and chat, Pinecone handles integrated embedding and retrieval, Backblaze B2 holds private files, Atlas holds application data, Clerk handles authentication, and Upstash supplies Redis for BullMQ.

## Run the application

Use Node.js 24 and npm 11. If PowerShell blocks the npm script shim, use `npm.cmd` for the commands below.

1. Run `npm ci` from the repository root.
2. Copy the frontend and server env templates into `frontend/.env.local` and `server/.env` if those files do not already exist. Use keys from the same Clerk development instance in both files. Keep the frontend at `http://localhost:3000`, the API at `http://localhost:3001`, and the server's `APP_ORIGIN` aligned with the frontend origin.
3. Run `npm run db:indexes` to prepare the application collections in Atlas. The default database is `virallens`. This command can be rerun.
4. From three terminals, run `npm run dev:web`, `npm run dev:api`, and `npm run dev:worker`. The worker uses the same server environment as the API and connects to Upstash. Stop it when finished to avoid idle Redis usage.
5. Open `http://localhost:3000`, sign in, and upload a PDF, TXT, or Markdown file. The dashboard polls through verification, extraction, and indexing. **Ready** means search can return evidence from that version. **Retry** resumes a recoverable failure from its last saved checkpoint.

The worker requires the configured OpenAI extraction model and a Pinecone Documents API index with integrated `llama-text-embed-v2` on the stored `chunk_text` field. The existing index is sufficient. On startup and during reconciliation, the worker picks up uploads left in **Awaiting indexing** from Phase 2.

Set `UPLOAD_MAX_BYTES`, `UPLOAD_MAX_PDF_PAGES`, and `UPLOAD_MAX_DOCUMENTS` in the server environment to override the defaults of 10 MiB, 100 PDF pages, and 50 documents per user.

Use the authenticated `POST /api/documents/search` endpoint with a JSON body containing `q` to retrieve excerpts with original PDF pages or text line ranges. See the [API contracts](docs/api-contracts.md) and [RAG pipeline](docs/rag-pipeline.md) for processing limits and rate-limit behavior. Chat is planned for Phase 4.

Run `npm run lint`, `npm run typecheck`, `npm test`, and `npm run build` to verify the workspace. The optional `test:documents:atlas` and `test:knowledge:atlas` npm scripts in `@virallens/server` create and remove isolated test databases on the configured Atlas instance.

## Run Phase 0

```sh
npm ci
npm run typecheck
npm run phase0:local
```

Copy `frontend/.env.example` to `frontend/.env.local` for frontend configuration and `server/.env.example` to `server/.env` for probes and server-side configuration. Add keys in those local files. Both are ignored by Git.

Phase 0 runs without Docker. Set `REDIS_URL` to your Upstash TLS Redis connection URL (`rediss://`) and check the plan's command allowance.

```sh
npm run phase0:infra -- redis
npm run phase0:infra
npm run phase0:rag
```

See the [Phase 0 runbook](docs/phase-0.md) for provider setup, fixture expectations, evidence and cleanup. Follow the [development plan](docs/development-plan.md) and see [progress](docs/progress.md) for the current status.
