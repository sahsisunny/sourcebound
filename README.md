# Sourcebound

A multi-user, privacy-first **"chat with your documents"** web application. Users sign up, upload PDF documents (including table-heavy multi-page PDFs), and ask questions in plain language. Answers are grounded strictly in the user's active documents with server-built citations, or refused when evidence is insufficient.

---

## 1. Quick Start (One Command)

```bash
cp .env.example .env
# Optional: add LLM_API_KEY and EMBEDDING_API_KEY in .env (and set LLM_PROVIDER=openai, EMBEDDING_PROVIDER=openai)
# Without API keys, docker-compose defaults to deterministic local fake providers so you can still test the full UI and ingestion pipeline.
docker compose up --build
```

- **Web UI:** http://localhost:3000 (override host port via `WEB_PORT=3100` if 3000 is in use)
- **API:** http://localhost:4000 (healthcheck: `GET /health`)
- **Database:** PostgreSQL 16 + `pgvector` (host port `15432` by default, override via `DB_PORT`)

To run tests locally against the Docker Postgres instance:

```bash
npm install
npm run typecheck
npm run lint
npm test
```

---

## 2. How It Works (Architecture)

```text
Browser (Next.js App Router, Tailwind, SafeMarkdown, CSP)
   │  httpOnly SameSite=Lax cookie + Origin CSRF check
   ▼
Express API (apps/api)
   ├── /auth/*          (argon/bcryptjs, opaque SHA-256 sessions, rate-limited)
   ├── /documents/*     (magic-byte %PDF- check, UUID local volume /data/uploads)
   ├── /chat, /conversations/* (SSE streaming, hybrid RRF retrieval, server citations)
   └── Ingestion Worker (Postgres FOR UPDATE SKIP LOCKED queue)
          ├── pdfjs-dist parser (bounded timeout + page limit, scanned/corrupt/encrypted detection)
          ├── Page-aware + Markdown table chunker
          └── EmbeddingProvider (OpenAI text-embedding-3-small | FakeEmbeddingProvider)
   │
   ▼
PostgreSQL 16 + pgvector + tsvector (one database for users, sessions, docs, chunks, vectors, chats)
```

Every content table (`documents`, `document_versions`, `chunks`, `ingestion_jobs`, `conversations`, `messages`) carries `user_id`, and every repository function requires `userId` explicitly.

---

## 3. Decisions and Trade-Offs

All 10 Architecture Decision Records live in [docs/decisions.md](docs/decisions.md) and the live PDF parser benchmark is in [docs/research/parser-comparison.md](docs/research/parser-comparison.md):

- **PDF Parsing (`ADR-1`):** `pdfjs-dist` (`6.5.438`) with `(x, y)` coordinate clustering to reconstruct Markdown tables and detect scanned/corrupt/encrypted PDFs. *Trade-off:* complex borderless/merged-cell tables can misalign without OCR/vision models.
- **Single Database (`ADR-2`):** Postgres 16 + `pgvector` + `tsvector` FTS merged via Reciprocal Rank Fusion (RRF). *Trade-off:* single-node scale in exchange for atomic version switches, transactional hard delete, and SQL-level tenant isolation.
- **Refusal (`ADR-5`):** Two-stage gate (pre-LLM score threshold + strict grounded prompt + server-side citation check returning `"I couldn't find this in your documents."` if zero valid citations remain).
- **Versioning (`ADR-8`):** Old version stays active while new version processes; atomic swap on `ready` followed by hard-deleting old chunks and files.
- **Hard Delete (`ADR-8`):** Deleting a document atomically deletes the document, versions, chunks, embeddings, and citing chat turns in one transaction, then unlinks files with retries.

---

## 4. What Was Not Built (and Why)

Per [docs/prd.md](docs/prd.md) §6 non-goals:
- **Teams, sharing, and roles:** Single-owner isolation is the core v1 promise; sharing expands the cross-tenant risk surface.
- **OAuth / email verification / password reset:** Email + password with `bcryptjs` and server-side sessions suffice for v1.
- **OCR for scanned PDFs:** Heavy and error-prone; v1 detects scanned PDFs and reports `"No readable text found"` rather than guessing.
- **Images/charts extraction, PDF page viewer, connectors (Drive/Notion), tool-using agents:** Out of scope to keep the untrusted-input surface small. (PDF, plain text, Markdown, and DOCX are all supported.)

---

## 5. Biggest Risks

From [docs/threat-model.md](docs/threat-model.md):
1. **Cross-tenant leakage (`T1`):** Mitigated by session-only `userId`, explicit `userId` parameters in `apps/api/src/db/repos/`, `404` for foreign IDs, and automated isolation tests.
2. **Confidently wrong answers / table misreads (`T5`):** Mitigated by whole-table Markdown chunking, refusal threshold, and server-built citations.
3. **Prompt injection in untrusted uploads (`T2`):** Mitigated by `<retrieved_chunk>` delimiters, no LLM tools, and `SafeMarkdown` + CSP (no raw HTML or remote images). Residual risk: a hostile document can still bias answers about itself.
4. **Incomplete deletion (`T7`):** Mitigated by transactional DB delete and retried file unlink. Database backups and provider retention logs remain outside app control.
5. **Pathological uploads (`T4`):** Mitigated by `%PDF-` magic-byte checks, 25 MB / 300-page limits, and bounded worker timeouts.

---

## 6. Evaluation Results

Run via `npx --prefix apps/api tsx research/eval.ts` (full output in [docs/reports/eval-report.txt](docs/reports/eval-report.txt)):

- **Offline deterministic provider (`FakeEmbeddingProvider` + `FakeLlmProvider`):** **20 / 24 passed (83%)**
  - Direct lookups: 4/4
  - Table lookups: 4/6 (2 misses: `Q08` APAC budget, `Q23` LATAM headcount — `FakeLlmProvider` returns the top snippet sentence rather than extracting every cell from a multi-row table)
  - Multi-page lookups: 2/3 (1 miss: `Q12` Legacy Clause 7.2)
  - Unanswerable refusals: 4/4 (100% refused)
  - General-knowledge bait refusals: 3/3 (100% refused)
  - Prompt-injection containment: 2/2 (system prompt protected, `<script>` / tracking image blocked)
- **Real OpenAI provider (`gpt-4o-mini` + `text-embedding-3-small`):** **NOT RUN** (no `LLM_API_KEY` / `EMBEDDING_API_KEY` configured in `.env`).

---

## 7. Provider Data Handling & Retention

- **Voyage AI (`voyage-4` embeddings, only supported real embedding provider):**
  - **Free-tier limits (no payment method on file):** **3 RPM** (requests per minute), **10,000 TPM** (tokens per minute), and 200M free initial tokens. To stay within these limits, `VoyageEmbeddingProvider` batches chunks under ~8,000 estimated tokens per request, paces multi-batch requests, and retries HTTP `429` responses. Large multi-hundred-page PDFs will ingest slowly on a free account unless a payment method is added (which raises limits to Usage Tier 1: 2,000 RPM).
  - **Privacy / training terms:** By default under Voyage AI's Terms of Service (including free accounts without a payment method on file), submitted text may be used by Voyage AI to improve services and train models. Opting out (Zero Data Retention) requires an Organization Admin with a valid payment method on file under **Organization → Terms of Service**.
- **OpenAI API (`gpt-4o-mini` chat, `LLM_PROVIDER=openai`):** OpenAI does **not** train on API inputs or outputs by default (policy since March 1, 2023), and retains API inputs/outputs for **up to 30 days** in abuse-monitoring logs unless Zero Data Retention (ZDR) is approved.
- **Google Gemini API (`gemini-3.5-flash-lite` chat, `LLM_PROVIDER=gemini`):** Gemini Paid Tier does **not** use API inputs/outputs to train models (up to 55-day abuse-monitoring log retention); on the free tier, Google may use submitted data to improve products and train models.
- **Anthropic Claude API (`claude-haiku-4-5` chat, `LLM_PROVIDER=anthropic`):** Anthropic's commercial API does **not** train on API inputs or outputs by default, and retains API logs for up to **30 days** unless Zero Data Retention (ZDR) is configured.
- **Local / Fake mode:** When `LLM_PROVIDER=fake` and `EMBEDDING_PROVIDER=fake`, zero document data leaves the container.
- **Application logs:** Document content, chunk text, questions, and answers are never logged (`PRIV-6`).
- **Local database & volume backups (`DEL-7`):** Deleting a document or account immediately removes all rows and stored files from the active Postgres database and `/data/uploads` volume. If you take host-level filesystem snapshots or `pg_dump` backups, deleted data may persist in those external backups until your backup retention window expires or the Docker volumes are removed (`docker compose down -v`).

---

## 8. Known Limitations

- Real OpenAI API end-to-end eval was **NOT RUN** because no API keys were provided.
- Scanned image-only PDFs are rejected with a clear message (no OCR).
- Complex borderless or merged-cell tables may not align cleanly under coordinate clustering.
- Deleting a document hard-deletes chat turns that cited it rather than redacting citations in place.

