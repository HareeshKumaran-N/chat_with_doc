# ViralLens

ViralLens is a take-home assessment for a private document collection with source-grounded chat. Upload a document, wait for it to become **Ready**, and ask questions across your indexed files.

| Path | Purpose |
| --- | --- |
| `frontend/` | Next.js, Tailwind CSS, shadcn/ui and Clerk. |
| `server/` | Express API, separate BullMQ worker entry point, MongoDB models and TypeScript Phase 0 probes. |
| `packages/shared/` | Shared session, document, search, and error validation schemas. |
| `docs/` | Requirements, architecture, engineering decisions, development plan and evaluation. |

The monorepo uses one Git repository and npm workspaces. OpenAI handles extraction and chat, Pinecone handles integrated embedding and retrieval, Backblaze B2 holds private files, Atlas holds application data, Clerk handles authentication, and Upstash supplies Redis for BullMQ.

## Run the application

Use Node.js 24 and npm 11. If PowerShell blocks the npm script shim, use `npm.cmd` for the commands below.

Each application keeps its local configuration in a Git-ignored environment file. Its tracked `.env.example` lists the variables to set and provides safe defaults or placeholders.

1. Run `npm ci` from the repository root.
2. Copy the frontend and server env templates into `frontend/.env.local` and `server/.env` if those files do not already exist. Use keys from the same Clerk development instance in both files. Keep the frontend at `http://localhost:3000`, the API at `http://localhost:3001`, and the server's `APP_ORIGIN` aligned with the frontend origin.
3. Run `npm run db:indexes` to prepare the application collections in Atlas. The default database is `virallens`. This command can be rerun.
4. From three terminals, run `npm run dev:web`, `npm run dev:api`, and `npm run dev:worker`. The worker uses the same server environment as the API and connects to Upstash. Stop it when finished to avoid idle Redis usage.
5. Open `http://localhost:3000`, sign in, and upload a PDF, TXT, or Markdown file. The dashboard polls through verification, extraction, and indexing. **Ready** means search can return evidence from that version. **Retry** resumes a recoverable failure from its last saved checkpoint.

If the document or chat list returns `DATABASE_UNAVAILABLE`, run `npm run phase0:infra -- mongo` to ping the database configured in `server/.env`. If the ping fails, check that the Atlas cluster is active and that your current public IP is allowed in its Network Access list. [Atlas connection troubleshooting](https://www.mongodb.com/docs/atlas/troubleshoot-connection/)

The worker requires the configured OpenAI extraction model and a Pinecone Documents API index with integrated `llama-text-embed-v2` on the stored `chunk_text` field. The existing index is sufficient. On startup and during reconciliation, the worker picks up uploads left in **Awaiting indexing** from Phase 2.

Set `UPLOAD_MAX_BYTES`, `UPLOAD_MAX_PDF_PAGES`, and `UPLOAD_MAX_DOCUMENTS` in the server environment to override the defaults of 10 MiB, 100 PDF pages, and 50 documents per user.

Choose **New chat** in the dashboard to ask a question or a follow-up. A citation shows the supporting quote and original page or line range, with an authenticated download of the original. Set `OPENAI_CHAT_MODEL` in `server/.env` using the model in the template. The chat and extraction calls share the configured OpenAI rate budgets. See the [API contracts](docs/api-contracts.md) and [RAG pipeline](docs/rag-pipeline.md) for details.

Chat context defaults to 12 recent messages within `CHAT_HISTORY_TOKEN_BUDGET=2000`, with `CHAT_EVIDENCE_TOKEN_BUDGET=6000` for retrieved evidence. `CHAT_HISTORY_MAX_MESSAGES` can lower the message limit. Both roles are included after source validation. Greetings and capability questions skip retrieval. Document answers can include cited interpretations and supported findings alongside explicit evidence gaps. Startup rejects a shared provider token budget too small for the configured context and output allowances. The master, routing and structured-output prompts live in `server/src/chat/prompts/`.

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
