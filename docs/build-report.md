# Sourcebound Build Report

Generated at end of unattended build run.

## 1. Per-Slice Status vs. Requirement IDs

| Slice | Requirements | Status | Notes |
|---|---|---|---|
| **0. Research & ADRs** | `DOC-9`, `PRIV-7`, `DEL-7` | **Done** | Real parser benchmark on `fixtures/` in `docs/research/parser-comparison.md`; 10 ADRs in `docs/decisions.md`. |
| **1. Auth & Isolation** | `AUTH-1`..`4`, `PRIV-1`, `PRIV-2`, `PRIV-5` | **Done** | `bcryptjs`, `httpOnly` `SameSite=Lax` cookies, CSRF `Origin` check, rate limits, `createTwoUsers` isolation harness. |
| **2. Upload & Ingestion** | `DOC-1`, `DOC-4`..`9`, `SEC-5`, `SEC-6`, `SEC-10`, `PRIV-4`, `PRIV-6` | **Done** | `pdfjs-dist` worker with timeout, Markdown table chunking, magic-byte check, scanned/corrupt/encrypted handling. |
| **3. Retrieval & Chat** | `ANS-1`, `ANS-2`, `ANS-7`, `CIT-1`..`5`, `SEC-1`..`4`, `PRIV-3` | **Done** | Hybrid `pgvector` + FTS (RRF) with SQL-level `user_id` + active-version filter, SSE streaming, `SafeMarkdown`, Citation Panel. |
| **4. Versioning** | `VER-1`..`6` | **Done** | Duplicate-name prompt, "Upload new version", atomic switch on `ready`, hard delete of old chunks/files, superseded badge. |
| **5. Hard Delete** | `DEL-1`..`6`, `AUTH-5` | **Done** | Transactional DB delete (including citing turns), retried file unlink, permanent confirmation modal, account delete. |
| **6. UI Polish & CSP** | `NFR-6`, `SEC-4` | **Done** | `Escape` handlers, `aria-label`s, focus-visible outlines, strict CSP & `X-Content-Type-Options: nosniff`. |
| **Real-provider checks** | `PRIV-7` (live OpenAI) | **NOT RUN** | No `LLM_API_KEY` / `EMBEDDING_API_KEY` in `.env`; all tests & E2E ran with deterministic `FakeEmbeddingProvider` + `FakeLlmProvider`. |

## 2. Test & Evaluation Totals

- **API Tests (`apps/api`):** **6 files, 36/36 tests passed** (`health`, `auth-isolation`, `upload-ingestion`, `retrieval-chat`, `versioning`, `hard-delete`).
- **Web Tests (`apps/web`):** **3 files, 19/19 tests passed** (`page`, `api`, `safe-markdown`).
- **Total Automated Tests:** **55 / 55 passed**, `tsc --noEmit` clean, `eslint apps/` clean.
- **Evaluation Set (`research/eval.ts`):** **20 / 24 passed (83%)** under `FakeEmbeddingProvider` + `FakeLlmProvider` (`docs/reports/eval-report.txt`). Real OpenAI eval: **NOT RUN**.

## 3. Screenshot Index (`docs/screenshots/`)

Captured via `e2e/sourcebound.e2e.mjs` against the live Docker Compose stack (`http://localhost:3100` -> `http://localhost:4000`):

1. `01-signup.png` — Account creation form
2. `02-empty-library.png` — Signed-in empty library with upload limits
3. `03-upload-processing.png` — Document in `Processing` state
4. `04-document-ready.png` — Document `Ready` with page count
5. `05-cited-answer.png` — Grounded answer with clickable citation chip
6. `06-citation-panel-open.png` — Citation panel showing source snippet, version, and page
7. `07-not-found-refusal.png` — Out-of-scope question returning `"I couldn't find this in your documents."`
8. `08-replace-version-prompt.png` — Same-name upload prompting Replace vs. Keep both
9. `09-updating-state.png` — Document showing `Updating` badge while v2 processes
10. `10-new-version-answering.png` — v2 active and answering with `[1] sample-tables.pdf v2 p.1-2`
11. `11-failed-upload-with-reason.png` — `corrupt.pdf` failing with readable reason
12. `12-delete-confirmation.png` — Permanent deletion confirmation dialog
13. `13-deleted-document-gone.png` — Library empty after deleting documents
14. `14-second-account-empty-library.png` — Second user account isolated with empty library

## 4. "Decided by Agent, Unreviewed" Choices

1. **PDF Parser (`ADR-1`):** `pdfjs-dist` (`6.5.438`) with coordinate clustering.
2. **Providers (`ADR-3`):** OpenAI (`gpt-4o-mini` + `text-embedding-3-small`) behind `LlmProvider` / `EmbeddingProvider` interfaces, with `fake` fallback when keys are absent.
3. **Password Hashing (`ADR-9`):** `bcryptjs` instead of `argon2` for zero-native-build compatibility on `node:22-alpine`.
4. **Hard-Delete Chat Semantics (`ADR-8`):** Hard-delete chat turns citing a deleted document rather than redacting citations in place.
5. **Test Runner & File Parallelism:** `vitest` with `fileParallelism: false` in `apps/api` to avoid cross-file `ingestion_jobs` queue races against the shared Postgres DB.

## 5. Open Blockers

- **Missing `docs/brief.pdf` and real user `fixtures/`:** Synthetic fixtures were generated in `fixtures/` so parser benchmarks, tests, eval, and screenshots could run.
- **Missing API keys:** Real OpenAI API calls were **NOT RUN**.

## 6. Three Riskiest Things to Review by Hand

1. **Table extraction heuristic (`apps/api/src/ingestion/chunker.ts`):** Test on your real complex PDFs (merged cells, multi-line cells, borderless tables).
2. **SQL isolation & cascade deletes (`apps/api/src/db/repos/retrievalRepo.ts`, `documentsRepo.ts`):** Audit every query to confirm `user_id` is always enforced and no edge-case turns survive deletion.
3. **Real OpenAI provider behavior (`apps/api/src/providers/llm.ts`, `embeddings.ts`):** Add your `OPENAI` keys to `.env` and re-run `research/eval.ts` to verify streaming SSE and `[chunk:<uuid>]` citation formatting with `gpt-4o-mini`.

## 7. What You Must Do Before Submitting

1. Add your real `LLM_API_KEY` and `EMBEDDING_API_KEY` to `.env`, set `LLM_PROVIDER=openai` and `EMBEDDING_PROVIDER=openai`, and run `research/eval.ts` + a manual sanity check.
2. Review `docs/decisions.md` and `AI-LOG.md` (which includes two real bugs caught during Playwright E2E).
3. Record your short demo video (`DLV-5`) and push to your submission repo.

