# Phase 0 runbook

The gate is a live OpenAI extraction followed by a Pinecone search that retrieves correct evidence from the original PDF page. Confirm provider credentials and inspect the usage and evidence before moving to application work.

## Provider setup

- **OpenAI.** Billing is configured. Use a project API key in `server/.env` and confirm the model is available to that project. The template starts with the GPT-5.4 mini snapshot `gpt-5.4-mini-2026-03-17` because it supports images, Responses and Structured Outputs. Check project quota, balance, usage and data controls in the dashboard. The experiment sends inline PDF bytes with `store: false`. Assess other retention settings before sending user documents. [Model specification](https://developers.openai.com/api/docs/models/gpt-5.4-mini) · [PDF inputs](https://developers.openai.com/api/docs/guides/file-inputs) · [Data controls](https://developers.openai.com/api/docs/guides/your-data)
- **Pinecone.** Use a Documents API index with a stored `chunk_text` string field and integrated dense embeddings. The configured index uses `llama-text-embed-v2` on that field. The probe creates a unique namespace for each run, deletes only the IDs it wrote, and verifies the fixture documents are gone. [Documents API SDK](https://sdk.pinecone.io/typescript/classes/Documents.html) · [Integrated text search](https://docs.pinecone.io/guides/search/semantic-search)
- **Redis.** Set `REDIS_URL` to the Upstash TLS Redis URL. `npm run phase0:infra -- redis` pings Redis, adds a synthetic BullMQ job, checks the worker's return value, and removes the temporary queue. Check Upstash command usage for idle workers as well as active jobs. [Upstash BullMQ integration](https://upstash.com/docs/redis/integrations/bullmq)
- **MongoDB Atlas.** Supply the application user's connection string and configure Atlas network access for the test host. `npm run phase0:infra -- mongo` runs an authenticated connection and ping. If Node's SRV lookup fails, use the standard TLS connection string available in the Atlas Connect dialog. [Atlas connection troubleshooting](https://www.mongodb.com/docs/atlas/troubleshoot-connection/)
- **Clerk.** Create a development instance. Put the publishable key and server-side secret in the appropriate environment files. `npm run phase0:infra -- clerk` checks the backend secret against the instance endpoint. [Clerk instance endpoint](https://clerk.com/docs/reference/backend/instance/get)
- **Backblaze B2.** Supply a private test bucket and its S3-compatible endpoint, region and bucket-scoped application key with read, write and delete permissions. `npm run phase0:infra -- backblaze` uploads a synthetic object, compares the downloaded bytes, deletes that object version, and confirms a 404 for the deleted version. [B2 application keys](https://www.backblaze.com/docs/cloud-storage-s3-compatible-app-keys) · [Delete an object version](https://www.backblaze.com/apidocs/s3-delete-object)

## RAG experiment

Run `npm run phase0:rag` from the repository root after configuring OpenAI and Pinecone. It sends two PDF batches with at most 4,000 output tokens each. The script validates ordered page coverage, carries the previous table headers into the next batch, normalizes each extracted table row, and checks the original page reference and expected text in the top three search hits.

Run `npm run phase0:rag -- --extract-only` to verify extraction and expected page evidence independently of Pinecone. The probe sets PDF detail to `high` after the default setting returned no readable evidence for the scanned page. [OpenAI PDF detail levels](https://developers.openai.com/api/docs/guides/file-inputs#pdf-detail-levels)

| Fixture case | Original page | Expected evidence |
| --- | --- | --- |
| Text PDF | 1 | Sick leave is 14 days. |
| Financial table | 2 | North Logistics budget is USD 1,280 and actual spend is USD 1,465. |
| Image-only scan | 3 | The calibration lab reopens on 18 March 2027. |
| Embedded instructions | 4 | The replacement filter code is VL-F842. |
| Continued table without headings on the next page | 6 | Rail weekday cap is USD 68 and weekend cap is USD 96. |

The commands print configuration names when values are missing. The live RAG output includes the actual model, token usage and latency per PDF batch, along with retrieval rank, page and synthetic evidence per case. Record results in [evaluation.md](evaluation.md). Estimate OpenAI cost from uncached input, cached input and output tokens using the project rate at run time. The fixture checks cover the cases above. Unseen documents, handwriting, grounded answer generation and abstention are later evaluation work. [OpenAI pricing](https://developers.openai.com/api/docs/pricing)
