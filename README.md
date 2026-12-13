# Talk To Doc

Talk To Doc is a conversational document workspace. Upload PDFs, Markdown, or plain text to a private knowledge base, ask a question across files, and open the supporting page or lines from the answer. Follow-up questions can refer to an earlier exchange. Replacing a file changes which version can support an answer, including in saved conversations.

**[Live Demo](https://talk-to-doc.up.railway.app)**

Use it to find a clause in a lease, compare figures across receipts, trace a requirement through technical reports, or ask which inventory entries explain a discrepancy. For calculations, the scope of the answer depends on the rows available as evidence.

## Deployment

Talk To Doc runs on Railway in Singapore. The Next.js frontend, Express API, and BullMQ background worker deploy independently. The worker consumes document jobs through Upstash Redis and has no public endpoint.

[Backend API](https://talk-to-doc-api.up.railway.app) · [API Health Check](https://talk-to-doc-api.up.railway.app/health)

## Run locally

Use Node.js 24 and npm 11. The web app, API, and worker run locally against managed services. From the repository root:

1. Install the locked workspace dependencies with `npm ci`.
2. Copy the [frontend template](frontend/.env.example) to `frontend/.env.local` and the [server template](server/.env.example) to `server/.env` if those files do not already exist. Fill in your own credentials. Both local files are Git-ignored.
3. Use the same Clerk instance for both apps. Set the frontend API origin to `http://localhost:3001` and the server's `APP_ORIGIN` to `http://localhost:3000`. The server also needs a reachable MongoDB Atlas database, an Upstash TLS Redis URL, a private Backblaze B2 bucket, OpenAI model access, and a Pinecone Documents API index with integrated `llama-text-embed-v2` embeddings on `chunk_text`.
4. Run `npm run db:indexes` once for the configured database. Then run **`npm run dev`**. One terminal shows the `web`, `api`, and `worker` logs. The worker consumes jobs without opening an HTTP port.
5. Open `http://localhost:3000`, sign in, upload a file, and wait for **Ready**. Choose **New chat**, ask about a specific detail, and open the file pill beneath the answer to inspect its source.

Ctrl+C stops the group. In PowerShell, use `npm.cmd` if script execution is restricted and answer **Y** if Windows asks to terminate the batch job. If document and chat lists report `DATABASE_UNAVAILABLE`, run `npm run phase0:infra -- mongo` and check the cluster status and Atlas network access for your current IP.

| Task | Command from repository root |
| --- | --- |
| Run processes individually, with API watch mode | `npm run dev:web`, `npm run dev:api`, `npm run dev:worker` in separate terminals |
| Build and serve the production web app | `npm run build` followed by `npm run start --workspace=frontend` |
| Start the API and worker separately | `npm run start --workspace=server` and `npm run worker --workspace=server` in separate processes |
| Check the workspace | `npm run lint`, `npm run typecheck`, `npm test` |

## System architecture

The browser talks to Express for document and chat operations. Uploads return while a separate worker builds the searchable version. Chat uses the API directly, so a question can use ready documents while another file is processing.

```mermaid
flowchart LR
    Web["Next.js web app"] -->|Sign in| Clerk
    Web -->|Authenticated HTTP| API["Express API"]
    API -->|Verify session| Clerk
    API --> Mongo["MongoDB Atlas"]
    API --> B2["Private Backblaze B2"]
    API -. Queue job .-> Redis["BullMQ / Upstash Redis"]
    Redis -. Deliver job .-> Worker["Background worker"]
    Worker --> B2
    Worker --> Mongo
    Worker -->|Index chunks| Pinecone
    Worker -->|Extract PDF| OpenAI
    API -->|Search| Pinecone
    API -->|Route and answer| OpenAI
```

| Component | Responsibility |
| --- | --- |
| `frontend/` · Next.js, TypeScript, Tailwind CSS, shadcn/ui | Document library, processing states, chat history and source inspection. Clerk handles sign-in. |
| `server/` · Express, TypeScript, BullMQ | Authenticate requests, manage document and chat lifecycles, and run retryable ingestion and cleanup outside the HTTP process. Upstash Redis also coordinates provider rate limits. |
| `packages/shared/` · Zod | Validate the request and response shapes shared by the browser and server. |
| MongoDB Atlas and Backblaze B2 | Atlas holds ownership, versions, structured evidence, checkpoints and conversations. B2 holds the private originals. |
| Pinecone | Embed and rank chunks within an owner's namespace. Search identifies candidates. Atlas supplies the source structure and current version state. |
| LangChain and OpenAI | Extract structured PDF content, interpret chat intent and generate grounded answers through bounded model calls. The server controls access to data and tools. |

## From upload to searchable evidence

```mermaid
flowchart TD
    Upload["Validate upload, limits and ownership"] --> Store["Reserve version and store original in B2"]
    Store --> Queue["Queue background verification and processing"]
    Queue --> Verify["Worker verifies stored file"]
    Verify --> PDF["PDF: extract pages in batches with OpenAI"]
    Verify --> Text["TXT / Markdown: parse locally with line references"]
    PDF --> Blocks["Save structured blocks and checkpoints in Atlas"]
    Text --> Blocks
    Blocks --> Chunks["Build searchable text and table chunks"]
    Chunks --> Index["Pinecone embeds and indexes chunks"]
    Index --> Ready["Confirm visibility and activate version"]
```

PDF extraction retains page references. Text formats retain line ranges. Table chunks carry headers so a matched value can be interpreted in context. Checkpoints, bounded retries, and visible failure states let recoverable jobs resume without repeating completed extraction.

A replacement stays pending while the previous version remains searchable. Once indexing is confirmed, the server switches the active version atomically. Deletion excludes the file from search and source access immediately, then queues storage and index cleanup. Previously saved answers that depend on an unavailable version are hidden or redacted. Other turns in the conversation remain available.

## From question to cited answer

```mermaid
flowchart TD
    Request["Authenticate and validate chat request"] --> History["Load recent turns and revalidate their sources"]
    History --> Route["Classify intent and rewrite contextual query"]
    Route -->|Social or out of scope| Direct["Server supplies conversational reply or redirect"]
    Route -->|Document, analytical, follow-up or uncertain| Search["Search owner's eligible versions in Pinecone"]
    Search --> Recover["Recover Atlas evidence and expand relevant table blocks"]
    Recover -->|Usable evidence| Model["Generate structured answer with supporting quotes"]
    Recover -->|No usable evidence| Abstain["Explain evidence is insufficient"]
    Model --> Validate["Check citation IDs and exact quotes"]
    Validate -->|Valid| Save["Recheck sources and persist turn"]
    Validate -->|Unsupported| Abstain
    Abstain --> Save
    Direct --> Save
    Save --> Deliver["Deliver response and grouped file sources"]
```

Both user and assistant turns help resolve references such as “which of those items cost more?” Prior answers are context. Document facts still require evidence from eligible sources. By default the server uses up to 12 recent messages within an estimated 2,000 tokens, and up to 6,000 tokens of evidence. The server environment template exposes both budgets.

A table-row hit can bring in its complete parent table block when it fits. That block may cover only part of a larger table, so an exhaustive total needs evidence for the whole requested scope. The assistant can answer a supported portion, distinguish an interpretation from a documented fact, and identify what remains unresolved.

The server validates cited quotations against supplied evidence and groups citations by file for inspection. An exact match establishes where a quote came from. Whether it supports a particular inference still requires judgment. Responses are persisted before the API delivers them in chunks.

## Security and consistency

- Clerk verifies the session. The server derives ownership from the authenticated user and checks it for document, conversation, and original-file access.
- Tenant-scoped retrieval and active-version checks constrain evidence selection. A final source check protects a turn if a document changes during generation.
- Filenames, document text, and conversation history are untrusted input. Prompts distinguish evidence from instructions. The model has no database or storage tools.
- Zod validates external inputs and structured model output. Request IDs and transactional writes protect chat retries from saving duplicate exchanges. Shared provider budgets govern extraction and chat calls.

## Evaluation

| Method | What was checked |
| --- | --- |
| Synthetic documents | Journals exercised narrative follow-ups, legal documents exercised clause lookup, and inventory ledgers exercised row retrieval, comparisons, and calculations. Answers and citations were compared with known entries. |
| Manual review | The developer also used personal receipts and legal files, replaced documents with versions containing changed facts, repeated the questions, then deleted the sources and inspected earlier chats. Two users received separate document sets to check tenant isolation. API responses and processing states were reviewed alongside the answers. |
| Scripted provider checks | `npm run phase0:local` checks the local fixture. `npm run phase0:infra` checks configured services. `npm run phase0:rag` exercises extraction and retrieval with synthetic evidence. Live probes require credentials and can incur usage. |
| Automated and integration tests | `npm test` runs the server regression suite. For disposable database integration checks, run `npm run test:documents:atlas --workspace=server` and `npm run test:knowledge:atlas --workspace=server`. These exercise retries, isolation, source invalidation, and concurrent lifecycle changes with controlled provider behavior. |
| AI-assisted browser checks | Playwright smoke sessions exercised sign-in, uploads, chat, source inspection, version changes, and deletion. Some used live providers. The responsive interface check used mocked document and chat responses. These were targeted browser sessions. |

Manual review informed changes to query rewriting and table evidence preparation. The developer observed better table comparisons and calculations on the reviewed examples. The recorded conversational regression run passed 34 automated tests, lint and typechecking. The [evaluation log](docs/evaluation.md) distinguishes live checks, isolated integrations and supplied-evidence model calls.

## AI-assisted development

AI assisted with architecture exploration, implementation, debugging, prompts, synthetic fixtures, evaluation scripts, browser checks, and documentation. Human review and source comparisons helped catch errors that a successful API response could hide. For example, an early rewrite carried a prior training topic into a follow-up about leave eligibility. A browser check exposed the extra answer. After narrowing the prompt to use history to resolve references, the repeat check returned the eligible group with its PDF citation.

Read the production [routing prompt](server/src/chat/prompts/routing.ts), [answer instructions](server/src/chat/prompts/master.ts), and [structured output instructions](server/src/chat/prompts/output.ts).

## Documentation

| Topic | Further reading |
| --- | --- |
| Product scope and system design | [Requirements](docs/requirements.md) · [Architecture](docs/architecture.md) · [Engineering decisions](docs/engineering-decisions.md) |
| Evidence, storage and access boundaries | [Ingestion and RAG pipeline](docs/rag-pipeline.md) · [Data models](docs/data-models.md) · [API contracts](docs/api-contracts.md) |
| Verification and development history | [Evaluation](docs/evaluation.md) · [Provider probe runbook](docs/phase-0.md) · [Development plan](docs/development-plan.md) · [Progress](docs/progress.md) |
