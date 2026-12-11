# Sourcebound Build Report

Generated at end of unattended build run.

## 1. Per-Slice Status vs. Requirement IDs

| Slice | Requirements | Status | Notes |
|---|---|---|---|
| **0. Research & ADRs** | `DOC-9`, `PRIV-7`, `DEL-7` | **Done** | Real parser benchmark on `fixtures/` in `docs/research/parser-comparison.md`; 12 ADRs in `docs/decisions.md`. |
| **1. Auth & Isolation** | `AUTH-1`..`4`, `PRIV-1`, `PRIV-2`, `PRIV-5` | **Done** | `bcryptjs`, `httpOnly` `SameSite=Lax` cookies, CSRF `Origin` check, rate limits, `createTwoUsers` isolation harness. |
| **2. Upload & Ingestion** | `DOC-1`..`10`, `SEC-5`, `SEC-6`, `SEC-10`, `PRIV-4`, `PRIV-6` | **Done** | `pdfjs-dist` worker with timeout, `textParser` (`.txt`/`.md`), `mammoth` (`.docx`), Markdown table chunking, magic-byte/UTF-8/ZIP checks. |
| **3. Retrieval & Chat** | `ANS-1`..`7`, `CIT-1`..`5`, `SEC-1`..`4`, `PRIV-3` | **Done** | Hybrid `pgvector` + FTS (RRF) with SQL-level `user_id` + active-version filter, follow-up history, SSE streaming, `SafeMarkdown`, Citation Panel. |
| **4. Versioning** | `VER-1`..`6` | **Done** | Duplicate-name prompt, "Upload new version", atomic switch on `ready`, hard delete of old chunks/files, superseded badge. |
| **5. Hard Delete** | `DEL-1`..`6`, `AUTH-5` | **Done** | Transactional DB delete (including citing turns), retried file unlink, permanent confirmation modal, account delete. |
| **6. Providers & Observability** | `NFR-6`, `NFR-8`, `SEC-4` | **Done** | OpenAI (`gpt-4o-mini`), Gemini (`gemini-3.5-flash-lite`), Anthropic (`claude-haiku-4-5`), Voyage AI (`voyage-4`), colorized zero-content structured logs, CSP. |

## 2. Test & Evaluation Totals

- **API Tests (`apps/api`):** **15 files, 65/65 tests passed** (see `docs/reports/cleanup-checks.txt`).
- **Web Tests (`apps/web`):** **3 files, 19/19 tests passed** (`page`, `api`, `safe-markdown`).
- **Total Automated Tests:** **18 files, 84 / 84 passed**, `tsc --noEmit` clean, `eslint apps/` clean.
- **Evaluation Set (`research/eval.ts`):** **20 / 24 passed (83%)** under `FakeEmbeddingProvider` + `FakeLlmProvider` (`docs/reports/eval-report.txt`).

## 3. Screenshot Index (`docs/screenshots/`)

Screenshots: to be regenerated.

## 4. "Decided by Agent, Unreviewed" Choices

1. **PDF Parser (`ADR-1`):** `pdfjs-dist` (`6.5.438`) with coordinate clustering.
2. **Providers (`ADR-3`):** Voyage AI (`voyage-4`) for embeddings and OpenAI (`gpt-4o-mini`), Google Gemini (`gemini-3.5-flash-lite`), or Anthropic (`claude-haiku-4-5`) for chat, with `fake` fallback in `NODE_ENV=test`.
3. **Password Hashing (`ADR-9`):** `bcryptjs` instead of `argon2` for zero-native-build compatibility on `node:22-alpine`.
4. **Hard-Delete Chat Semantics (`ADR-8`):** Hard-delete chat turns citing a deleted document rather than redacting citations in place.
5. **Test Runner & File Parallelism:** `vitest` with `fileParallelism: false` in `apps/api` to avoid cross-file `ingestion_jobs` queue races against the shared Postgres DB.

## 5. Architecture & Verification

- See [docs/architecture.md](docs/architecture.md) for system, ingestion, retrieval/chat, and hard-delete diagrams.
- See [docs/reports/cleanup-checks.txt](docs/reports/cleanup-checks.txt) for final typecheck, lint, test, and fresh-clone Docker Compose verification.

