# Requirements and scope
Source: ViralLens Take-Home: Chat With Your Documents, two-page brief. Deadline 48 hours from receipt. Build from scratch; TypeScript throughout; Next.js + Tailwind CSS frontend, Express backend. AI tools expected. No ready-made chat-with-docs product/template; secrets out of repo.

Users sign up, upload their own documents, and ask natural-language questions across their personal collection. Reviewers will use unseen documents. User concerns in brief: wrong answers worse than no answer; show sources; private documents and derived data; newer versions must supersede old ones; long PDFs with tables; documents from others may contain unknown content; deletion must mean gone.

Engineering interpretation: grounded answers/abstention, citations, tenant isolation, explicit replacement and deletion, table-aware extraction, prompt injection mitigation. These are interpretations, not prescribed implementations.

V1 agreed direction: PDF primary, TXT and Markdown secondary (all undergo structure-aware preparation); user-wide knowledge base, optional document selection if time permits; document list/status/retry/replace/delete, chat sessions and follow-ups, source links. Proposed limits: 10 MB per file, up to 100 PDF pages, 50 documents per user; validate against model quotas and make configurable. Do not silently truncate. Optional name (default filename), description and tags; metadata is not verified source evidence.

Out of scope: general-purpose agents, LangGraph, Graph RAG, exhaustive cross-document analytics, forecasts, dedicated handwriting pipeline, elaborate UI, Kubernetes. Scanned/handwritten PDF quality to be tested; abstain or explicitly fail on unreadable content. No claim of guaranteed accuracy or injection immunity.

Submission: repo with commit history; deployed URL OR one command to start everything; README with run instructions, architecture, decisions/trade-offs, omissions and biggest risks; AI setup/main prompts and one real AI mistake plus how caught; short demo video and one decision to defend hardest.
