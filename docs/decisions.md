# Architecture Decision Records (ADRs)

Project: Sourcebound  
Status: Decided by agent, unreviewed (autonomous build run)

---

## ADR-1: PDF parsing for long, table-heavy PDFs

- **Context:** Must parse 200–300 page PDFs in TypeScript/Node, preserve page numbers (`DOC-6`), keep tables whole as Markdown (`DOC-7`), and detect scanned/corrupt/encrypted files (`DOC-5`, `DOC-8`).
- **Options considered:**
  1. `pdfjs-dist` (v6.5.438, Mozilla PDF.js) with custom x/y coordinate clustering for table-to-Markdown reconstruction.
  2. `unpdf` (v3.0.0, serverless PDF.js wrapper) — clean TS API, still requires custom coordinate logic for tables.
  3. `pdf2json` (v4.1.1) — outputs page/text JSON with coordinates, heavier legacy API.
  4. `pdf-parse` (v2.4.5) — flattens layout and breaks tables.
- **Decision (Decided by agent, unreviewed):** `pdfjs-dist` (`6.5.438`) run in a bounded worker with a timeout, paired with a coordinate-clustering table extractor that groups text items by y/x alignment into Markdown tables.
- **Why:** Verified in `docs/research/parser-comparison.md`: parses 10-page table PDFs in 60ms with exact `(x, y)` coordinates, detects zero-text scanned PDFs, and throws typed `InvalidPDFException` / `PasswordException` in <10ms (whereas `pdf2json` hung >3000ms on corrupt/encrypted files).
- **What we give up:** Custom heuristic table reconstruction can misalign borderless or complex merged-cell tables compared to vision/OCR models.

---

## ADR-2: Database, vector store, and hybrid search

- **Context:** Need vector + keyword search with strict per-user isolation (`PRIV-3`), atomic version switching (`VER-4`), and transactional hard delete (`DEL-2`).
- **Options considered:**
  1. PostgreSQL 16 + `pgvector` + Postgres `tsvector` full-text search, merged via Reciprocal Rank Fusion (RRF).
  2. Dedicated vector DB (e.g., Qdrant or Pinecone) + separate PostgreSQL for metadata.
- **Decision:** Single PostgreSQL 16 instance with `pgvector` and `tsvector` FTS, merged in SQL using RRF.
- **Why:** Enforces `WHERE user_id = $1 AND version_id = active_version_id` inside the database query before ranking, guarantees atomic transactions for deletes/version swaps, and runs in one Docker container.
- **What we give up:** Horizontal vector sharding at multi-million-chunk scale (acceptable for v1 single-owner libraries).

---

## ADR-3: Embedding model and LLM provider

- **Context:** Need reliable grounded Q&A, low-latency streaming, and clear API data-retention/training terms to disclose in `README.md` (`PRIV-7`, `DEL-7`).
- **Options considered:**
  1. **OpenAI API** (`gpt-4o-mini` for chat, `text-embedding-3-small` 1536-dim for embeddings).
  2. **Google Gemini API Paid Tier** (`gemini-2.5-flash` + `gemini-embedding-001`) — must be Paid Tier (free tier trains on data outside EEA/UK/CH); 55-day abuse log retention.
  3. **Anthropic Claude API** (`claude-3-5-haiku` / `claude-sonnet-4-5`) — no native embedding model, requires a second provider.
- **Decision (Updated per user config):** **Voyage AI (`voyage-4`, `1024` dims)** for embeddings (`EMBEDDING_PROVIDER=voyage`) paired with **OpenAI (`gpt-4o-mini`)**, **Google Gemini (`gemini-3.5-flash-lite`)**, **Anthropic Claude (`claude-haiku-4-5`)**, or `fake` for chat (`LLM_PROVIDER`), all behind `EmbeddingProvider` / `LlmProvider` interfaces using native `fetch` (zero extra SDK dependencies).
- **Why:** User has a Voyage AI free account (`voyage-4` supports `output_dimension: 1024` and `input_type: "document" | "query"`). Supporting OpenAI (`gpt-4o-mini`), Google Gemini (`gemini-3.5-flash-lite`), and Anthropic Claude (`claude-haiku-4-5`) lets the user switch `LLM_PROVIDER=openai | gemini | anthropic` with `LLM_API_KEY`. OpenAI does not train on API data by default (30-day abuse retention); Gemini Paid Tier does not train on data (up to 55-day abuse retention), whereas Gemini free tier may use inputs for product improvement; Anthropic commercial API does not train on inputs/outputs by default (up to 30-day retention).
- **What we give up:** Under Voyage AI's **default** Terms of Service (including free accounts without a payment method / opt-out), submitted Customer Content may be used by Voyage AI to improve services and train models; opting out requires an Organization Admin with a payment method on file (Organization → Terms of Service). Disclosed in `README.md`.

---

## ADR-4: Chunking strategy (page-aware and table-safe)

- **Context:** Answers must cite exact pages (`DOC-6`, `CIT-1`) and never split tables arbitrarily (`DOC-7`).
- **Options considered:**
  1. Fixed-size character/token window across the whole document (breaks tables and blurs page boundaries).
  2. Page-aware structural chunking: separate prose blocks and Markdown tables per page.
- **Decision:** Page-aware chunking with whole-table preservation. Prose is chunked to ~500 tokens (~2,000 chars) with ~100-token overlap, tracking `page_start` and `page_end`. Tables are kept whole as Markdown; only tables exceeding ~1,200 tokens are split by rows with the Markdown header row repeated in each piece.
- **Why:** Guarantees every chunk has accurate page bounds and every table cell retains its column headers for retrieval and citation.
- **What we give up:** Slightly uneven chunk sizes and slightly more complex PDF page-to-chunk assembly.

---

## ADR-5: Refusal strategy

- **Context:** "A wrong answer is worse than no answer" (`ANS-1`, `ANS-2`, `CIT-5`).
- **Options considered:**
  1. Prompt-only refusal (always call LLM and ask it to refuse if unsure).
  2. Pre-LLM threshold gate only.
  3. Two-stage defense: pre-LLM retrieval score threshold + strict grounded prompt + server-side citation check.
- **Decision:** Two-stage defense + citation gate. If no chunks pass `RETRIEVAL_MIN_SCORE` (vector cosine similarity / hybrid threshold), skip the LLM and immediately return `"I couldn't find this in your documents."` Otherwise, instruct the model to use only `<retrieved_chunk>` blocks and cite chunk IDs; if zero valid retrieved chunk IDs remain after server validation, replace the response with the fixed refusal.
- **Why:** Eliminates LLM hallucination and cost on obviously out-of-scope queries while catching subtler unsupported claims at the citation-validation layer.
- **What we give up:** Risk of false-negative refusals if `RETRIEVAL_MIN_SCORE` is tuned too high (will calibrate on the eval set).

---

## ADR-6: Async ingestion and job queue

- **Context:** Long PDFs must not block HTTP requests (`DOC-1`, `DOC-4`), and hostile files must not crash the API (`SEC-6`).
- **Options considered:**
  1. Redis + BullMQ (adds another infrastructure service).
  2. Postgres-backed job queue (`FOR UPDATE SKIP LOCKED`) processed by a worker loop that spawns a bounded subprocess per PDF.
- **Decision:** Postgres-backed queue in `apps/api` with a separate worker entrypoint/loop and subprocess isolation (memory limit + timeout) for PDF parsing.
- **Why:** Zero extra infrastructure (uses existing Postgres), survives restarts, supports retries (up to 3 for transient embedding/network errors), and isolates parser crashes/timeouts from the Express server.
- **What we give up:** Lower throughput than dedicated brokers at high concurrency (sufficient for v1 single-node limits).

---

## ADR-7: File storage location and upload limits

- **Context:** Files must not be publicly addressable (`PRIV-4`), filenames must never be used as paths (`SEC-10`), and limits must bound cost/DoS (`DOC-9`).
- **Options considered:**
  1. Store raw PDF bytes in Postgres `bytea` (bloats DB backups and memory).
  2. S3/MinIO object storage (extra container/credentials).
  3. Local Docker volume (`/data/uploads/<user_id>/<version_id>.pdf`), served only via authenticated API check.
- **Decision:** Local Docker volume (`/data/uploads`) keyed strictly by internal UUIDs, with limits `MAX_UPLOAD_MB=25` and `MAX_PDF_PAGES=300`. PDF only for Must v1 (plain text/Markdown as Should).
- **Why:** Simple, fast, one-command Docker Compose setup, no path traversal risk, and easy to swap behind a storage interface later.
- **What we give up:** Multi-instance horizontal scaling without shared storage (not needed for v1).

---

## ADR-8: Deletion and versioning semantics

- **Context:** Hard delete must leave zero content (`DEL-2`, `DEL-3`), and version replacement must never serve stale content (`VER-3` to `VER-5`).
- **Options considered:**
  1. Soft-delete or redact citations in-place when a document is deleted (`"[Deleted document]"`).
  2. Hard-delete messages/turns that cite the deleted document.
- **Decision:**
  - **Document delete:** Inside one DB transaction, hard-delete `chunks`, `document_versions`, `documents`, and any `messages` (and their paired user prompt) that cite the deleted document, then delete the file from `/data/uploads` with retry/error surfacing (`DEL-5`).
  - **Version replace:** Keep the old version `active` while the new version is `processing`. On `ready`, atomically update `documents.active_version_id` and set `superseded_at` on the old version, then hard-delete the old version's `chunks` and file (keeping only the metadata row for `VER-6` stale-version badge).
- **Why:** Guarantees zero remnants of deleted content anywhere in DB or chat history while preserving seamless availability during version updates.
- **What we give up:** Deleting a document removes the chat turns that depended on it rather than preserving redacted conversation text.

---

## ADR-9: Auth, sessions, and CSRF protection

- **Context:** Secure email/password auth (`AUTH-1` to `AUTH-4`), server-side session invalidation, no user enumeration.
- **Options considered:**
  1. Stateless JWTs (cannot invalidate immediately on logout without a blocklist).
  2. Third-party auth (OAuth/Clerk — out of scope per PRD).
  3. Opaque session tokens in Postgres + `httpOnly`, `SameSite=Lax` cookie + `argon2` password hashing.
- **Decision (Decided by agent, unreviewed):** Hand-rolled session auth using `bcryptjs` (`AUTH-3`, pure JS so it builds cleanly on `node:22-alpine` without native toolchains), 32-byte random opaque tokens (SHA-256 hashed in `sessions` table), `httpOnly` + `SameSite=Lax` + `Secure` (in prod) cookies, `Origin` header validation against `WEB_ORIGIN` for CSRF, and `express-rate-limit` on auth, upload, and chat endpoints.
- **Why:** Minimal dependencies, instant server-side logout invalidation, and zero external auth lock-in.
- **What we give up:** Requires a DB lookup per authenticated request (negligible at v1 scale).

---

## ADR-10: Local run layout (Docker Compose)

- **Context:** A reviewer must be able to run the full stack with `docker compose up` from a fresh clone (`NFR-1`).
- **Options considered:**
  1. Manual local Postgres + separate `npm run dev` terminals.
  2. Single `docker-compose.yml` running `db`, `api` (with migrations + worker), and `web`.
- **Decision:** Root `docker-compose.yml` with three services: `db` (`pgvector/pgvector:pg16` with healthcheck and persistent volume), `api` (`apps/api` running migrations, Express, and ingestion worker with `/data/uploads` volume), and `web` (`apps/web` Next.js App Router).
- **Why:** One command (`docker compose up`) brings up the entire working app consistently on macOS/Linux.
- **What we give up:** Slightly slower image build on first run compared to running Node directly on host.

---

## ADR-11: UI icons and accessibility audit tooling (`ui-v2`)

- **Context:** The UI v2 redesign requires crisp monochrome icons and automated WCAG AA accessibility verification in Playwright E2E.
- **Options considered:** Hand-rolled inline SVGs everywhere vs `lucide-react`; manual a11y checks vs `@axe-core/playwright`.
- **Decision:** Add `lucide-react` in `apps/web` for tree-shaken SVG icons and `@axe-core/playwright` in `e2e/` for automated WCAG AA audits.
- **Why:** Zero runtime network requests (CSP-safe), consistent stroke icons, and repeatable automated accessibility gating.
- **What we give up:** Two small, well-maintained dependencies.

---

## ADR-12: DOCX parsing (`DOC-3`)

- **Context:** Support `.docx` uploads (`DOC-3`) while keeping tables intact (`DOC-7`) and rejecting non-DOCX / corrupt files (`SEC-5`).
- **Options considered:**
  1. Hand-rolled `word/document.xml` parser over `jszip` (fragile across runs, styles, and table structures).
  2. `mammoth` (`convertToHtml`) with HTML table-to-Markdown conversion and shared prose/table chunking.
- **Decision:** Add `mammoth` in `apps/api` to convert `.docx` buffers to structured HTML, extract `<table>` blocks as intact Markdown tables and prose blocks as text chunks (`pageCount = 1`), and validate `PK\x03\x04` ZIP magic bytes on upload.
- **Why:** Well-tested DOCX extraction for paragraphs and tables without rolling a custom OOXML parser.
- **What we give up:** Visual page breaks are not preserved in `.docx` (stored as `page_start = 1, page_end = 1`), and one small dependency is added to `apps/api`.

