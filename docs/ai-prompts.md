# Build prompts

Prompts used to drive the AI agent (Antigravity), in order. Paste one at a time. After each one: read the plan, review the diff, run the checks yourself, commit with your own message, and log any AI mistake in `AI-LOG.md`.

Rules for every prompt are already in `AGENTS.md`, so the prompts stay short and refer to requirement IDs instead of repeating them.

---

## Prompt 0: Kickoff and research (no application code)

```text
You are helping me build Sourcebound, a multi-user "chat with your documents" RAG app, for a 48-hour take-home. The clock is running, so time-box and be decisive.

First read, in this order: AGENTS.md, docs/brief.pdf, docs/requirements.md, docs/prd.md, docs/threat-model.md. Treat them as the source of truth. Summarise back to me in under 15 lines what the product must guarantee, and list anything in the docs that is ambiguous or contradictory.

STAGE 1 GOAL: research and decide, with NO application code yet.

Produce docs/decisions.md using an ADR format (Context, Options considered, Decision, Why, What we give up). Keep each entry to 3 to 6 lines. Cover these decisions:

1. PDF parsing for long, table-heavy PDFs, within the "TypeScript throughout" constraint. Find candidate libraries or services that work from Node. Check current versions and maintenance status on the web rather than from memory. Then actually run the 2 or 3 best candidates on the sample PDFs in fixtures/ and compare: table cells preserved, page numbers available, speed, memory, behaviour on a scanned PDF and on a corrupt file. Write the comparison to docs/research/parser-comparison.md with real output excerpts. If fixtures/ has no suitable PDFs, tell me exactly what to add instead of inventing results.
2. Database and search: evaluate Postgres with pgvector plus Postgres full-text search, merged with reciprocal rank fusion, against at least one alternative. Judge on tenant isolation, hard delete, and one-command local setup.
3. Embedding model and LLM: recommend one of each. Check each provider's current data retention and training policy for API data, and quote where you found it. I must disclose this in the README.
4. Chunking: page-aware, tables kept whole as Markdown, size and overlap, how very large tables are split.
5. Refusal strategy: relevance threshold and when to skip the model entirely, versus relying on a strict prompt, versus both.
6. Async ingestion: simplest reliable approach for a 48-hour build (for example a database-backed job queue with a worker), including retries and failure states.
7. File storage location and upload limits.
8. Deletion semantics for chat messages that cite a deleted document (remove versus redact), and for replaced versions.
9. Auth and sessions: library or hand-rolled, cookie settings, CSRF approach.
10. Local run: docker compose layout so one command starts everything.

Rules for this stage:
- Do not scaffold the app or write feature code. Research scripts go in research/ only.
- Where you are recommending rather than certain, say so, and give the trade-off. I make the final call.
- Do not claim a library does something unless you ran it or read current documentation. Say which.
- Do not run git commit or git push.

When finished, give me: (a) a one-screen summary of your recommendations, (b) the decisions you want me to confirm, and (c) the 3 biggest risks you see in the chosen design. Then stop and wait for my approval before anything else.
```

---

## Prompt 1: Scaffold

```text
Decisions in docs/decisions.md are approved (changes: <list any changes here>).

Scaffold the monorepo: apps/web (Next.js App Router + Tailwind) and apps/api (Express), both TypeScript strict, with shared lint and typecheck scripts. Add docker-compose.yml so "docker compose up" starts the database, API and web. Add database migrations and the schema from section 10 of docs/prd.md, with user_id on every content table. Add a /health endpoint and a test runner with one passing test per app. Update .env.example to match the chosen providers.

First show me the plan: file tree, dependencies you will add (each justified in one line), and the schema. Wait for my OK before writing files. After building, run typecheck, lint, tests and "docker compose up" on a clean clone path, and paste the actual output.
```

---

## Prompt 2: Auth and the isolation test harness

```text
Implement AUTH-1 to AUTH-4 and PRIV-1, PRIV-2, PRIV-5.

Create a single data-access layer where every function takes userId explicitly, and a test helper that creates two users. Write the cross-user test suite FIRST so it runs against every endpoint as we add them (foreign ids must return 404). Include a test that forges a userId in body, query and headers and proves it is ignored.

Show a short plan first. Then implement, run all checks, and show real output.
```

---

## Prompt 3: Upload and ingestion

```text
Implement DOC-1, DOC-4 to DOC-9, SEC-5, SEC-6, SEC-10 with the chosen parser and queue.

Upload returns immediately with status "processing". A worker parses, chunks (page-aware, tables kept whole as Markdown), embeds and stores chunks, then sets "ready" or "failed" with a readable reason. Handle corrupt, encrypted, empty, oversized, renamed and scanned (no text) files. Include the minimal UI: upload control with stated limits, document list with live status.

Tests: one per failure type, a path-traversal filename test, and a test that a known table cell appears intact in a chunk with the correct page. Plan first, then implement, then show real check output.
```

---

## Prompt 4: Retrieval and chat with citations

```text
Implement ANS-1, ANS-2, ANS-7, CIT-1 to CIT-5, SEC-1 to SEC-4, PRIV-3.

Hybrid retrieval (vector plus full-text, merged), filtered by user_id and active version INSIDE the database query. Relevance threshold with a fixed "I couldn't find this in your documents" response. The model must return chunk ids; the server builds citations (document, version, page, snippet) from stored data and drops any citation that was not retrieved. If no valid citation remains, return the refusal. Stream answers. Wrap retrieved text in delimiters and treat it as untrusted. Render output as sanitised Markdown with no raw HTML and no remote images. Minimal chat UI with clickable citations.

Tests: fabricated chunk id removed, injection fixture does not change behaviour, out-of-scope question refused, <script> and tracking-image output neutralised, two similar users never cross at max top_k. Plan first. Show real output.
```

---

## Prompt 5: Versioning

```text
Implement VER-1 to VER-6.

Same-name upload asks replace or keep both; "upload new version" from the document menu. Old version stays active until the new one is ready, then switch atomically and delete the old file, chunks and embeddings. If the new version fails, the old stays active and the user is told. Show an "updating" state and version labels on citations.

Tests: a fact present only in v1 is not answerable after the switch, the failure path keeps v1 active, and no v1 chunks or vectors remain. Plan first. Show real output.
```

---

## Prompt 6: Hard delete

```text
Implement DEL-1 to DEL-5 (and DEL-6 if simple).

Delete in one transaction: file, versions, chunks, embeddings, cached results, and derived chat content per the decision in docs/decisions.md. Retry and surface file-store failures. Confirmation dialog stating deletion is permanent.

Write the test that scans every table and the file store for the document id and a unique phrase, and a test that searching that phrase afterwards returns the refusal. Plan first. Show real output.
```

---

## Prompt 7: Polish the UI

```text
Review the web app against docs/prd.md sections 7 and 8. Fix gaps in: empty states, error messages (specific and actionable), status badges, citation panel, the "not found" state, limits shown near the upload control, keyboard use and labels. No new features. List what you changed.
```

---

## Prompt 8: Evaluation and adversarial pass

```text
Create the evaluation set from section 5 of docs/requirements.md: scripts that load fixtures and run 20 to 30 questions (answerable, table lookups, unanswerable, general-knowledge bait, conflicting sources, injection). Report pass or fail per question and total, including failures. Do not tune the prompts to pass specific questions; tell me if you are tempted to. Then run the review checklist at the end of docs/threat-model.md and report each item with evidence.
```

---

## Prompt 9: README and clean-machine check

```text
Draft README.md with: how to run (one command), how it works (short architecture), decisions and trade-offs (linked to docs/decisions.md), what I chose not to build and why (from the PRD), the biggest risks (from the threat model, updated with what we learned), eval results including failures, provider data handling, and known limitations. Write plainly and honestly. Then follow the README on a fresh clone in a clean directory and report any step that failed.
```
