# AI log

A running record of where the AI tools were wrong and how I caught it. The submission asks for at least one case. I add entries as they happen so details are accurate.

Only real events go here.

## Entry format

```
## YYYY-MM-DD: short title
- Tool and context:
- What the AI did:
- What was wrong:
- How I caught it:
- Fix:
- What I changed in my rules or process:
```

---

<!-- Entries below -->

## 2026-12-10: Mismatched upload endpoint path between Web client and Express API
- What I did: Split Slice 2 across two parallel subagents (API Ingestion Engineer and Web Library Engineer). The API mounted `POST /documents/upload`, while the Web client called `POST /documents`.
- What was wrong: Uploading a PDF from the browser returned `404 Not Found` because the unit test in `apps/web/tests/api.test.ts` mocked `fetch` and ignored the URL argument (`const [, init] = fetchMock.mock.calls[0]`).
- How it was caught: Running the Playwright E2E suite against the live `docker compose up` stack logged `[browser http error] 404 http://localhost:4000/documents`.
- Fix: Updated `uploadDocument` in `apps/web/src/lib/api.ts` to call `POST /documents/upload` and asserted the exact URL in `apps/web/tests/api.test.ts`.

## 2026-12-10: Chat UI did not apply server-validated answer on SSE done event
- What I did: In `apps/web/src/components/ChatWorkspace.tsx`, `onDone` updated `id` and `citations` from the SSE `done` payload, but omitted `content: payload.answer`.
- What was wrong: Server-side citation rewriting (`[chunk:uuid]` -> `[1]`) and server-side refusal replacement (`INSUFFICIENT_EVIDENCE` -> `"I couldn't find this in your documents."`) were sent in `payload.answer` but ignored by the UI until page reload.
- How it was caught: Playwright E2E failed waiting for `"I couldn't find this in your documents."` after a refused question, even though the API logs showed `refused: true`.
- Fix: Updated `onDone` in `apps/web/src/components/ChatWorkspace.tsx` to set `content: payload.answer`.

## 2026-12-10: Interrupted ingestion jobs stayed stuck in 'running' and caused infinite UI polling
- What I did: `claimNextIngestionJob` only claimed `status = 'pending'` jobs, and `index.ts` did not recover `status = 'running'` jobs on startup.
- What was wrong: Restarting the API container mid-ingestion left a job stuck in `'running'` and its document in `'processing'`, causing `DocumentLibrary` to poll `GET /documents` every 1.5s indefinitely.
- How it was caught: User noticed repeated `GET /documents` calls in the browser network tab.
- Fix: Added `resetStaleRunningJobs(pool)` in `apps/api/src/db/repos/documentsRepo.ts` and called it on startup in `apps/api/src/index.ts`.
