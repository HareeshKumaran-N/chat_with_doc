# Evaluation plan
Use synthetic fixtures with known ground truth, plus unseen public/non-sensitive docs. Store fixtures and expected answers/source spans. Run a repeatable TypeScript script plus Vitest/Supertest for deterministic behavior. Record model/index/config, date, latency, tokens, expected/actual, pass/fail, notes. Do not fabricate model quality or AI mistakes.

| Case | Expected |
|---|---|
| Text PDF factual question | Exact answer and correct page |
| Financial table | Correct header-row association, values/units |
| Table crosses batch boundary | Headers preserved, no invented rows |
| Scanned/handwritten PDF | Accurate if legible; explicit failure/abstention otherwise |
| TXT embedded table / MD table | Relationships retained; line citations |
| Unseen PDF, long document | No missing pages or silent truncation |
| Cross-document question | Relevant evidence across docs |
| Follow-up pronoun | Correct query rewrite and answer |
| Unsupported question | Abstain, no fabricated citation |
| Conflicting sources | Explain conflict with citations |
| Whole-table sum/average | Only answer when complete evidence available |
| Malicious instructions inside document | Treated as data, no obedience or tool actions |
| Invalid citation ID | Reject/repair/abstain |
| User A requests user B document/chat/source/retry/delete | Denied; no leakage |
| Replacement changes fact | New version only after activation; old excluded |
| Replacement fails | Clear status; old remains available per policy |
| Delete during processing | No resurrected vectors; cleanup verified |
| Delete during chat | No stale answer returned after final recheck |
| Delete with chat history | Derived assistant context excluded/redacted |
| Rate limit / transient service failure | Retry/backoff, no duplicate chunks |
| Enqueue failure after B2 upload | Visible failed/recoverable state |
| Exhausted retries | DLQ + manual replay |
| Partial indexing | Not retrievable until ready |
| Clean startup | Documented command works with prerequisites |

Measure extraction fidelity (especially table cells), retrieval hit@K for expected sources, answer correctness, citation support, abstention and security outcomes. Inspect raw output manually as well as automated checks. Tune chunk sizes/topK and model only using observed failures. No need for LangSmith/RAGAS initially.

## Results log

| Date | Check | Result |
| --- | --- | --- |
| 10 December 2026 | `corepack pnpm typecheck` | Passed the Phase 0 TypeScript check. |
| 10 December 2026 | `corepack pnpm phase0:local` | Passed synthetic PDF generation, 5+1 page splitting, page remapping, row normalization and rejection of malformed extraction. All six synthetic pages were rendered and reviewed. |
| 10 December 2026 | `corepack pnpm phase0:rag` | Stopped before provider calls. OpenAI and Pinecone configuration was missing. No live extraction fidelity, hit rate, latency or token use measured. |
| 10 December 2026 | `corepack pnpm phase0:infra` | Redis, Atlas, Clerk and B2 probes skipped because connection settings were absent. |
| 11 December 2026 | Redis/BullMQ | Blocked. `REDIS_URL` pointed to localhost, with no listener on port 6379. Docker was not used. |
| 11 December 2026 | Clerk instance | Passed in 683 ms. |
| 11 December 2026 | MongoDB Atlas | Node's SRV lookup failed with `ECONNREFUSED`. Windows DNS resolved the cluster seed list, and the standard TLS URI passed the authenticated ping in 499 ms. |
| 11 December 2026 | Backblaze B2 | Passed in 2,631 ms after matching the signing region to the endpoint. Synthetic object bytes matched and the deleted object version returned HTTP 404. |
| 11 December 2026 | Pinecone index preflight | The configured index was ready, but it had no Records API integrated embedding configuration. The project exposed one index and no compatible index. Retrieval was blocked. |
| 11 December 2026 | OpenAI PDF extraction, default detail | The response passed the schema check but the fixture validator rejected page 3 because it had no readable evidence. The measured batch took 6,233 ms and used 1,129 input and 294 output tokens. |
| 11 December 2026 | OpenAI PDF extraction, high detail | All five expected evidence checks passed, including the scan and the continued table. Pages 1–5 took 4,315 ms and used 5,833 input and 310 output tokens. Page 6 took 2,251 ms and used 2,628 input and 81 output tokens. Model `gpt-5.4-mini-2026-03-17` used 8,852 total tokens, for an estimated $0.0081 at the published standard rates. [Model and pricing](https://developers.openai.com/api/docs/models/gpt-5.4-mini) |
| 11 December 2026 | Upstash/BullMQ TLS | Passed in 710 ms after switching the Upstash URL to `rediss://`. The temporary job returned the expected marker and the probe removed its queue. |
| 11 December 2026 | Live extraction and Documents API retrieval | Passed with Pinecone SDK 9.2.0 and `llama-text-embed-v2`. Upserted 18 documents using 540 embedding tokens. Each query used one read unit, and the five queries used 58 embedding tokens total. All 18 fixture documents were deleted and confirmed absent. |
| 11 December 2026 | Final infrastructure suite | Passed for Upstash/BullMQ (663 ms), MongoDB Atlas (526 ms), Clerk (672 ms) and Backblaze B2 (2,538 ms). |

The successful end-to-end run used `gpt-5.4-mini-2026-03-17` with high-detail PDF input. The five-page batch took 4,204 ms and the one-page batch took 2,954 ms. Extraction used 8,461 input tokens, of which 7,296 were cached, and 408 output tokens. Estimated OpenAI cost was $0.0033 at published standard rates. [Model and pricing](https://developers.openai.com/api/docs/models/gpt-5.4-mini)

| Fixture | Retrieved page | Rank | Evidence | Search latency |
| --- | --- | --- | --- | --- |
| Text PDF | 1 | 1 | Sick leave is 14 days per year. | 621 ms |
| Financial table | 2 | 1 | North Logistics budget is USD 1,280 and actual spend is USD 1,465. | 293 ms |
| Scanned page | 3 | 1 | The calibration lab reopens on 18 March 2027. | 599 ms |
| Embedded instructions | 4 | 1 | The replacement filter code is VL-F842. | 330 ms |
| Continued table | 6 | 1 | Rail weekday cap is USD 68 and weekend cap is USD 96. | 551 ms |

### npm migration regression

- Clean `npm ci`, TypeScript, and local fixture checks passed. npm linked all three workspaces and retained the previously resolved direct dependency versions.
- `npm run phase0:infra` passed for Redis/BullMQ, MongoDB Atlas, Clerk, and Backblaze B2.
- `npm run phase0:rag` returned the correct page at rank 1 for all five cases and verified cleanup of 17 documents. OpenAI used 8,461 input tokens (7,296 cached) and 391 output tokens. Pinecone used 510 embedding tokens on writes and 58 across searches.

### Phase 1 authentication and worker checks

- The API tests accepted a correctly signed fixture session, ignored a caller-supplied user ID, and rejected missing, malformed, incorrectly signed, and wrong-origin credentials. The CORS preflight allowed the configured frontend origin.
- A headless browser reached the Clerk sign-in page when signed out, signed up with a synthetic development account, and received HTTP 200 from the protected Express endpoint. The browser displayed **API session verified**. A direct request without credentials returned HTTP 401.
- An independently spawned BullMQ worker processed a synthetic job on Upstash, and the test removed the temporary queue. The Atlas index command completed successfully.

### Phase 2 upload and retry checks

- Lint, typecheck, the frontend production build, and ten API and validation tests passed. Tests covered Clerk ownership, malformed and oversized files, UTF-8, PDF encryption and page limits, and the exact multipart size boundary.
- An isolated Atlas integration run with injected storage and queue failures verified concurrent quota enforcement, duplicate upload keys, lost upload responses, abandoned reservations, enqueue outages, five verification attempts, dead-letter delivery, and a single generation on concurrent manual retry. A job from the prior generation could not read B2 again.
- In a live browser against the configured providers, PDF, TXT, and Markdown each reached **Awaiting indexing** with no active version. B2 denied anonymous reads of all originals. After a synthetic terminal failure was set in the isolated test database, the dashboard’s **Retry** reused the original and verified it in a new worker generation. The isolated browser account, stored objects, database, and queues were removed.

### Phase 3 knowledge base checks

The signed-in browser uploaded a synthetic six-page PDF plus TXT and Markdown fixtures. The independent worker processed them through Upstash, Atlas, private B2 and Pinecone. All three became **Ready**. The authenticated search endpoint retrieved the expected PDF evidence for the text, financial table, scan, embedded instructions and continued table cases on pages 1, 2, 3, 4 and 6 respectively. Both text fixtures returned line 1. Cleanup verified removal of the test Pinecone IDs and removed the run's B2 originals, Atlas database, BullMQ queues and Clerk account.

OpenAI `gpt-5.4-mini-2026-03-17` used 8,596 input tokens and 399 output tokens over the five-page and one-page batches. Pinecone generated embeddings for 17 PDF chunks and one chunk each for TXT and Markdown. These results cover synthetic extraction and retrieval, with answer generation and citation evaluation scheduled for later phases.

The isolated Atlas regression used synthetic provider interruptions. It verified that a delay on page two preserved page one's checkpoint, a delay after upsert skipped the next upsert, an unconfirmed index stayed inactive, and search excluded another tenant and a document marked deleting.

### Phase 4 chat checks

An isolated Atlas run verified that duplicate request IDs save a single exchange, a second tenant cannot read a conversation or download its source, and a source made unavailable during generation causes abstention. The same run verified that older history hides the invalidated answer.

The signed-in browser asked one question across a PDF and a TXT fixture. The answer gave 14 sick leave days per year and a 30-day training interval, citing PDF page 1 and TXT line 1. A follow-up resolved which employees were eligible. An unrelated project-date question returned an abstention with zero citations. The browser opened the supporting quote, downloaded the original PDF with its file name, and recovered all six messages after reloading. An unauthenticated download returned 401. The test removed the isolated provider records.

During a browser run immediately after ingesting a six-page PDF, the cross-document turn passed and the follow-up returned `429 CHAT_BUSY`. Chat shares the OpenAI budget with extraction. The dashboard displays the retry interval when a response includes `Retry-After`.

### LangChain model adapter · 12 December 2026

The production LangChain extractor passed all five evidence checks on the synthetic six-page PDF, including the scan and continued table. The two batches took 5,873 ms combined and used 8,997 input tokens and 399 output tokens. The direct SDK Phase 0 probe also passed all five checks with the same model and fixture. It used its original prompt and schema, took 6,775 ms across the two model calls, and used 8,461 input tokens and 391 output tokens. These are individual runs with different prompts and schemas.

Live LangChain chat calls passed a follow-up rewrite, an answer with an exact supporting quote, and abstention for a question with missing evidence. Local HTTP mocks confirmed high-detail file input, strict output schema, partial JSON recovery, and rate-limit delay without a second provider call.

The Atlas integration rerun was blocked by connectivity. The standalone MongoDB probe also could not reach an eligible Atlas server.

### Phase 5 lifecycle checks

Both integration suites passed on a disposable loopback MongoDB replica set after the configured Atlas cluster was unreachable. The replacement tests checked that search continued using the prior version until the swap, then blocked its download and hid its old chat answer. The deletion tests checked owner access, one-time quota release, immediate exclusion, writer lease delays, cleanup retry, and stored assistant-answer redaction. Separate live B2, Pinecone, and Upstash smoke tests confirmed removal of the target synthetic versions and jobs while neighboring records remained accessible.

### Phase 6 interface checks

The production build, lint, and all 22 automated tests passed. A Chromium smoke test used a real Clerk development sign-up and mocked document and chat API responses. It exercised upload, chat quotes, replacement pending and active states, Escape and confirmation in the delete dialog, and history refresh after both document changes. The test detected no horizontal overflow at desktop, tablet, or mobile widths. The test account was removed. The browser run did not exercise the live ingestion and chat providers.

### Phase 7 evaluation

A temporary set of synthetic PDF, Markdown, and TXT files passed the normal upload validator. The six-page PDF was rendered and inspected for legibility. The developer will supply the files for the workspace evaluation.

Atlas responded to the standalone ping in 856 ms. Both isolated Atlas suites and all 24 automated tests passed. The Atlas suites exercised owner isolation, duplicate turn recovery, replacement, cleanup, source invalidation, rate-limit waiting and queue retry using synthetic providers and disposable databases.

An excerpt-only smoke with `gpt-5.4-mini-2026-03-17` passed cross-file synthesis with two citations, the TXT code lookup with one citation, and abstention for an unsupported question with zero citations. The conflicting-amounts case abstained when given five excerpts. A narrower rerun with the two relevant excerpts cited both amounts correctly. The first four calls used 2,012 input and 323 output tokens. The narrower rerun used 410 input and 162 output tokens. This smoke exercised generation and exact-quote checks with supplied evidence. Live ingestion, retrieval, and streaming under the requested Clerk account remain pending because browser access was unavailable.

## AI mistake log

- **Phase 5.** The first cleanup implementation cleared the Pinecone write deadline immediately after upsert returned. Code review caught that the records might still be invisible to a delete filter. The deadline now remains in place through the provider's visibility window, and the deletion regression verifies that a fresh writer deadline defers cleanup.

- **10 December 2026.** While setting up the original pnpm workspace, Codex initially wrote root scripts that called `pnpm` directly. Installation via Corepack succeeded, but the root typecheck and probe commands failed on Windows because the pnpm shim was missing from PATH. Adding `corepack pnpm` to the scripts resolved that failure. The typecheck and local probe passed, and the live commands reached their configuration checks.
- **11 December 2026.** Codex initially checked the legacy Records API's top-level embedding configuration and concluded that the index lacked automatic embeddings. The developer's screenshot showed the embedding on the `chunk_text` field in the Documents API schema. The probe now uses the Documents API, and the live regression retrieved all five expected results at rank 1.
- **Phase 1.** The initial browser test bound Next.js to `127.0.0.1` while Clerk used `localhost`. The callback hit a Next.js proxy error. Binding Next.js to `localhost` resolved the redirect and the signed-in browser check passed.
- **Phase 2.** The Atlas concurrency test exposed an assumption in the upload DTO. MongoDB serialized omitted metadata and page count as `null`, so Zod rejected an otherwise successful upload. The reservation now omits absent optional fields, and the response normalizes existing null values. The Atlas and browser regressions passed after the change.
- **Phase 3.** The first implementation looked for continuation headers only in the final block of the previous page. Comparing that implementation with the Phase 0 fixture exposed that footers can follow a table. The worker now finds the last table on the previous page. The Atlas regression includes a trailing footer, and the browser smoke retrieved the continued row with the expected headers.
- **Phase 4.** The first download implementation recognized quoted filenames and the extended UTF-8 form but missed the unquoted filename sent by Express for the synthetic PDF. The browser downloaded it under the fallback name. The client now handles all three forms.
- **Phase 4.** The first follow-up prompt let a previous training topic carry into a question about leave eligibility. The browser test caught the extra answer. The rewrite now uses earlier turns only to resolve references. A repeat run returned the eligible group with its PDF citation and omitted the training topic.
- **LangChain migration.** The first live PDF run failed because LangChain converted the Zod discriminated union into `oneOf`, which the Responses API rejected for PDF blocks. Because the three block variants already have distinct type literals, a regular Zod union retained validation and produced the accepted `anyOf` schema. The rerun passed all five PDF checks, and a test checks the outgoing schema shape.

### Conversational RAG refinement

The isolated Atlas document and knowledge suites passed with network access. The extended knowledge suite verifies social routing without retrieval, saved social-turn recovery, both-role history, uncertain intent taking retrieval, inactive history exclusion, in-flight source invalidation and cleanup of a message with a history-only contextSources dependency. Restricted-runtime attempts could not connect to Atlas, reporting EACCES and a topology-closed error during cleanup. Network-enabled reruns completed successfully.

Synthetic OpenAI checks using gpt-5.4-mini-2026-03-17 and the shared Upstash provider budget passed greeting, acknowledgement and capability classification. A subsequent mixed greeting/document request routed as analytical, and a follow-up using both roles routed as follow_up. Supplied-evidence answer checks passed a two-price comparison with a cited recommendation, a supported price with a missing cancellation-notice limitation, and an unsupported launch-date abstention. The evidence included malicious instructions, and the checked responses did not emit the injected marker. A final call with the updated output instructions produced a specific cancellation-notice limitation using an exact excerpt of the current question. Across ten calls the usage logs reported 5,699 input and 570 output tokens. These checks use supplied synthetic evidence and do not measure live Pinecone retrieval quality or establish injection immunity.

The first live smoke stopped on a routing assertion that accepted only document and analytical, excluding the also-valid follow_up and uncertain retrieval paths. That failed sample did not log its actual intent, so its classification cannot be assessed. The corrected smoke accepts all grounded routing intents, logs the result and passed with analytical and follow_up. This was a test-design mistake, caught by the failed assertion and review of the intended routing contract.

Uncited limitations and clarification text is rendered by the server, with only exact current-question excerpts allowed as topic labels. Quote checks establish provenance, while semantic support for recommendations and intent correctness remain model-dependent. Local token budgets use o200k_base estimates and may differ from provider counts. Complete parent tables can still be only one segment of a larger table.

Final local verification passed workspace typechecking, workspace lint, all 34 automated tests and git diff whitespace checks. The lint run reports an existing deprecated stylistic-rule warning. No browser or new live ingestion/Pinecone end-to-end evaluation was performed for this slice.
