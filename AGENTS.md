# ViralLens — coding agent instructions
Read docs/requirements.md, architecture.md, rag-pipeline.md, data-models.md, api-contracts.md, development-plan.md, engineering-decisions.md, evaluation.md and progress.md before implementation. These are the distilled design discussion, not evidence of completed work. The original assessment brief is authoritative.

- Work from this single Git root using npm workspaces. Use `frontend/` for Next.js, Tailwind CSS, shadcn/ui and TypeScript. Use `server/` for Express and independently running BullMQ workers in TypeScript. Use `packages/shared/` for shared types and validation schemas as needed. Keep frontend and server environment files separate.
- Work one phase or vertical slice at a time. State the plan and acceptance criteria, implement, run checks/tests, review diff, update progress and decisions. Stop at phase boundary for developer review. Do not silently change agreed architecture or add services/frameworks.
- Treat privacy, source grounding, active versions, deletion and untrusted document content as core requirements. Derive tenant identity from verified Clerk auth, never client input. No LLM tools with database or storage access. Never log sensitive document text, secrets or tokens.
- Validate external input and model output using Zod. Prefer deterministic transforms, explicit error states, idempotent jobs and bounded retries. Do not claim model output is verified merely because it passes schema validation.
- Check installed SDK versions and official docs for exact interfaces, quotas and model availability. Do not invent credentials, model IDs, API results or test passes. Use synthetic documents for experiments. Ask developer before paid provisioning, deployment, or destructive external operations.
- Keep secrets in ignored local env files; commit only placeholders. Share DTOs and validation schemas, not server credentials or database models with browser code. Use meaningful feature commits (developer reviews before commit/push). Record a genuine AI mistake and how it was caught in docs/evaluation.md; do not fabricate one.
- Format each commit as `[Title] - Summary`. Use the feature, phase, or major change as the title. Example `[Phase 3] - Add checkpointed PDF extraction`.
- Prioritize the assessment over extra features. No agents, LangGraph, Graph RAG or analytical database tools for V1. Keep implementation runnable via Docker Compose with documented prerequisites.

- Active provider decisions: OpenAI API for extraction and chat, Backblaze B2 private storage, Upstash Redis for BullMQ. Do not provision AWS services. An S3-compatible client library is acceptable for B2. Use native OpenAI Responses API where LangChain does not expose required PDF or structured-output functionality. Track token usage and verify data retention settings; do not claim store:false guarantees zero retention.

## UI rules

1. Always use the shadcn MCP server to search for and fetch relevant components before writing any UI.
2. Use shadcn components for buttons, cards, inputs, dialogs, and tables whenever a matching component exists. Do not hand-write replacements.
3. Style with Tailwind utilities and project theme tokens only. Avoid arbitrary hex colors and inline styles.
4. Use a consistent spacing scale such as `gap-4`, `gap-6`, and `gap-8`. Use one font family and establish a clear visual hierarchy through size, weight, and spacing.
5. Design loading, empty, and error states for every screen. Verify that the screen and its states work on mobile.
6. Keep animations subtle. Use React Bits only where an animation adds value.
7. Reuse existing project components before adding new ones.
