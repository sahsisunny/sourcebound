# Sourcebound

A multi-user, privacy-first **"chat with your documents"** web application. Users sign up, upload PDF, plain text, Markdown, and DOCX documents (including table-heavy multi-page PDFs), and ask questions in plain language. Answers are grounded strictly in the user's active documents with server-built citations, or refused when evidence is insufficient.

> **Quick navigation:** [Demo Video](docs/demo/sourcebound-demo.mp4) · [Screenshots](#9-demo-video--screenshots) · [Architecture](docs/architecture.md) · [ADRs](docs/decisions.md) · [Requirements](docs/requirements.md) · [AI Log](AI-LOG.md)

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

See [docs/architecture.md](docs/architecture.md) for detailed Mermaid architecture and execution flow diagrams.

```text
Browser (Next.js App Router, Tailwind, SafeMarkdown, CSP)
   │  httpOnly SameSite=Lax cookie + Origin CSRF check
   ▼
Express API (apps/api)
   ├── /auth/*          (bcryptjs, opaque SHA-256 sessions, rate-limited)
   ├── /documents/*     (magic-byte / UTF-8 / ZIP check, UUID local volume /data/uploads)
   ├── /chat, /conversations/* (SSE streaming, hybrid RRF retrieval, follow-up history, server citations)
   └── Ingestion Worker (Postgres FOR UPDATE SKIP LOCKED queue)
          ├── Parsers: pdfjs-dist (.pdf), textParser (.txt/.md), mammoth (.docx)
          ├── Page-aware + intact Markdown table chunker
          └── EmbeddingProvider (Voyage AI voyage-4 | FakeEmbeddingProvider)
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

## 6. Verification & Evaluation

- **Automated Checks & Tests:** Run `npm run typecheck`, `npm run lint`, and `npm test` (with Postgres running per §1) to verify the full API and Web test suites.
- **Evaluation Set (`npx --prefix apps/api tsx research/eval.ts`):**
  - **Pipeline smoke test (`FakeEmbeddingProvider` + `FakeLlmProvider`):** **20 / 24 passed (83%)** — this verifies end-to-end retrieval, refusal, citation, and prompt-injection plumbing only, not product answer quality.
  - **Real-provider evaluation (OpenAI / Gemini / Anthropic + Voyage AI):** **NOT RUN** until measured with live API keys.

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

- Real-provider end-to-end evaluation (`OpenAI` / `Gemini` / `Anthropic` + `Voyage AI`) is **NOT RUN** until measured with live API keys.
- Scanned image-only PDFs are rejected with a clear message (no OCR).
- Complex borderless or merged-cell tables may not align cleanly under coordinate clustering.
- Deleting a document hard-deletes chat turns that cited it rather than redacting citations in place.

---

## 9. Demo Video & Screenshots

<video src="docs/demo/sourcebound-demo.mp4" controls preload="metadata" width="100%"></video>

- **Narrated Demo Video:** [docs/demo/sourcebound-demo.mp4](docs/demo/sourcebound-demo.mp4) (`95s`, `1280x800` with AI voiceover) — covers signup, PDF upload and table-safe ingestion, grounded Q&A with server-built citations, out-of-scope refusal, document versioning, hard delete, and the single-PostgreSQL architectural decision.

### Key Screenshots

**Cited Answer & Source Snippet Panel (Light & Dark)**

![Cited answer and citation panel in light mode](docs/screenshots/ui-v2/05-cited-answer-and-panel-light.png)
![Cited answer and citation panel in dark mode](docs/screenshots/ui-v2/06-cited-answer-and-panel-dark.png)

### All Screenshots (`docs/screenshots/ui-v2/`)

| Flow | Screenshot |
| --- | --- |
| Landing & Auth | [00-landing-light.png](docs/screenshots/ui-v2/00-landing-light.png), [01-login-light.png](docs/screenshots/ui-v2/01-login-light.png), [02-signup-light.png](docs/screenshots/ui-v2/02-signup-light.png) |
| Library & Ingestion | [03-empty-library-light.png](docs/screenshots/ui-v2/03-empty-library-light.png), [04-document-ready-light.png](docs/screenshots/ui-v2/04-document-ready-light.png), [10-failed-upload-light.png](docs/screenshots/ui-v2/10-failed-upload-light.png) |
| Cited Chat & Refusal | [05-cited-answer-and-panel-light.png](docs/screenshots/ui-v2/05-cited-answer-and-panel-light.png), [06-cited-answer-and-panel-dark.png](docs/screenshots/ui-v2/06-cited-answer-and-panel-dark.png), [07-not-found-refusal-dark.png](docs/screenshots/ui-v2/07-not-found-refusal-dark.png) |
| Versioning & Hard Delete | [08-replace-version-prompt-light.png](docs/screenshots/ui-v2/08-replace-version-prompt-light.png), [09-updating-state-light.png](docs/screenshots/ui-v2/09-updating-state-light.png), [11-delete-confirmation-light.png](docs/screenshots/ui-v2/11-delete-confirmation-light.png) |
| Mobile (`390px`) & Isolation | [12-mobile-390-chat.png](docs/screenshots/ui-v2/12-mobile-390-chat.png), [13-mobile-390-citation-sheet.png](docs/screenshots/ui-v2/13-mobile-390-citation-sheet.png), [14-mobile-390-library-drawer.png](docs/screenshots/ui-v2/14-mobile-390-library-drawer.png), [15-second-account-empty-library.png](docs/screenshots/ui-v2/15-second-account-empty-library.png) |

