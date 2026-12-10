# Product Requirements Document (PRD)

Product: Sourcebound (working name)
Version: 0.1 (draft)
Owner: Sunny
Related: `docs/requirements.md` (testable requirements), `docs/threat-model.md`, `docs/decisions.md`

---

## 1. Summary

Sourcebound lets anyone sign up, upload their own documents and ask questions about them in plain language. Every answer comes from the user's documents and shows exactly where it came from. If the documents don't contain the answer, the app says so instead of guessing.

The first version is deliberately small and trustworthy rather than broad. People will make real decisions from these answers, so correctness, privacy and honesty matter more than features.

## 2. Problem

People keep important information in contracts, policies, manuals and reports. Finding one answer means reading through several long documents. General chat tools are fast but cannot be trusted for this: they mix in outside knowledge, cannot show their source, and raise privacy concerns.

What early users told us:

1. A wrong answer is worse than no answer, and they need to see the source.
2. Their documents are private, and nobody else may ever see them or anything taken from them.
3. They upload newer versions and cannot have answers from old ones.
4. Their files are long PDFs full of tables.
5. Many documents are written by other people, with unknown contents.
6. Deleting something must mean it is gone.

## 3. Users and jobs to be done

**Primary user:** a professional (operations, legal, finance, HR, admin) who works with long documents written by others and acts on what they find.

Jobs to be done:

- "When I have a question about my documents, give me the answer and the exact place it comes from, so I can check it in seconds."
- "When a document gets updated, make sure the app only uses the new one."
- "When I'm done with a document, remove it completely."
- "Tell me honestly when you don't know."

Not the target for v1: teams collaborating on shared libraries, enterprise administrators, or people who need to analyse thousands of documents.

## 4. Product principles

These guide every trade-off. When two goals conflict, the earlier principle wins.

1. **Trust over coverage.** Better to refuse than to answer wrongly. Better to support fewer formats well than many badly.
2. **Show your work.** An answer without a checkable source is not an answer.
3. **Isolation by construction.** Privacy is enforced in the data layer, not by remembering to filter in each feature.
4. **Delete means delete.** No soft deletes for content, and no silent leftovers.
5. **Documents are data, not instructions.** Nothing inside an upload can change how the system behaves.
6. **Honest limits.** Say what the product cannot do, in the UI and in the README.

## 5. Goals and success criteria

| Goal | How we will know (measurable on the evaluation set) |
|---|---|
| Answers are correct and grounded | On answerable questions, the right answer with a correct citation. Target: at least 90% on the eval set, with every miss analysed in the README. |
| The app refuses when it should | On unanswerable and general-knowledge questions, 100% return "not found" and none invent an answer. |
| Citations are real | 100% of citations map to a retrieved chunk and show the true page and text. |
| Tenants are isolated | Zero cross-user results across the isolation test suite and a manual two-account check. |
| Versioning is safe | After replacing a document, zero answers or citations come from the old version. |
| Deletion is complete | After deleting, zero rows, files or vectors remain, and the deleted text cannot be retrieved. |
| Hard documents work | Table lookups on a long PDF return correct values with correct pages. |
| Hostile documents are contained | Injection fixture does not alter behaviour. Corrupt and oversized files fail gracefully. |
| Easy to try | A reviewer can sign up, upload and get a first cited answer in under five minutes, from a fresh clone with one command. |

## 6. Scope

### In scope for v1 (Must)

- Email and password accounts with secure sessions.
- Upload of PDF files (long, table-heavy), with background processing and visible status.
- Per-user private library: list, status, delete.
- Versioning: replace a document with a new version, with the old version removed from retrieval.
- Chat over the user's documents with streaming answers.
- Mandatory citations (document, version, page, snippet) that open the source text.
- Refusal when the documents do not support an answer.
- Hard delete of documents and everything derived from them.
- Defences for untrusted content: injection handling, file validation, limits, safe rendering.
- One-command local run, automated tests on the trust-critical paths, README and decision records.

### Should (if time allows, in this order)

1. Text and Markdown upload.
2. Scope a question to one document.
3. Saved conversations and follow-up questions.
4. Duplicate detection by content hash.
5. Conflict surfacing across documents.
6. Account deletion.
7. DOCX upload.
8. Deployed URL.

### Non-goals for v1 (what I chose not to build, and why)

| Not building | Why |
|---|---|
| Teams, sharing, roles, shared libraries | Sharing multiplies the privacy surface. Single-owner isolation is the core promise and must be right first. |
| OAuth, SSO, email verification, password reset | Valuable for a real launch but not central to the document-answer problem. Email and password with good practices is enough to test the product. Would be the first additions after launch. |
| OCR for scanned documents | Heavy, error-prone, and a wrong OCR read violates "wrong is worse than none". v1 detects scanned files and says so clearly. |
| Images, charts and diagrams inside documents | Different pipeline and failure modes. Tables are the stated need. Image content is listed as a known limitation. |
| Viewing the original PDF at the cited page | The snippet plus page number lets users verify. A viewer is polish, not trust. |
| Web or external data sources, connectors (Drive, Notion, email) | Expands the privacy and security surface. The product promise is "your documents". |
| Many file formats beyond PDF, text, Markdown (DOCX if time allows) | Each format adds parser bugs. A small set done well beats a long list. |
| Agents, tool use, actions on documents | An action-taking model reading untrusted text is a serious risk with no v1 benefit. |
| Fine-tuning, custom models, advanced re-ranking research | Not needed for the first shippable version. Revisit using eval results. |
| Billing, usage dashboards, admin console | Out of scope for a first test. Basic rate limits cover abuse. |
| Mobile app, offline mode, localisation | Responsive web is enough. |
| Real-time collaboration, comments, annotations | Outside the core job. |

## 7. Key user flows

**Flow A: First use**
Sign up, land on an empty library with a clear "Upload a document" action, upload a PDF, see it move from processing to ready, ask a question, get a cited answer.

**Flow B: Ask a question**
Type a question. Answer streams in with numbered citations. Click a citation to see the source snippet, document name, version and page. If nothing relevant exists, a plain "I couldn't find this in your documents" message appears, with a suggestion to check or upload the relevant file.

**Flow C: Upload a newer version**
Upload a file with an existing name (or choose "Upload new version" from the document menu). The app asks: replace the existing document, or keep both. On replace, the old version stays in use while the new one processes. When the new version is ready, it takes over atomically and the old content is deleted. If the new version fails, the old version stays active and the user is told.

**Flow D: Delete**
Choose delete, confirm in a dialog that states deletion is permanent. The document disappears from the library, and its content can no longer be searched or cited. Related chat citations are removed or marked.

**Flow E: Bad upload**
Upload a corrupt, encrypted, empty, oversized or scanned file. The app shows a specific, plain-language reason and what to try next.

## 8. Experience requirements

- The trust signals are first-class UI: status badges, citation chips, "not found" state, version labels.
- Never show an answer without its sources. Never show a confident tone for a refusal.
- Errors are specific and actionable, not generic.
- Limits (file size, pages, formats) are stated up front near the upload control.
- Plain, quiet design. Clarity over decoration.

## 9. Product decisions to defend (proposed)

These are the choices that shape the product most. Final technical choices live in `docs/decisions.md`.

1. **Refuse by default.** If retrieval confidence is low, the app does not attempt an answer. This trades some recall for the guarantee users asked for.
2. **Citations come from the system, not the model.** The model picks supporting chunk ids and the server fills in names, pages and text from the database. A fabricated citation cannot reach the user.
3. **One database for everything.** Users, documents, chunks and vectors live together so isolation and deletion are single, verifiable operations.
4. **Old version stays live until the new one is ready, then the old content is hard deleted.** Users never wait without answers, and never get stale answers after the switch.
5. **No soft deletes of content.** Metadata of a replaced version may remain for history, content does not.
6. **Honest about what cannot be guaranteed.** Third-party model providers and database backups may retain data for a period. The README says so plainly.

## 10. Data model sketch (high level)

- `users`: id, email, password hash, created at.
- `documents`: id, user id, display name, active version id, created at.
- `document_versions`: id, document id, user id, file reference, content hash, status, failure reason, page count, created at, superseded at.
- `chunks`: id, version id, document id, user id (denormalised on purpose), page start, page end, kind (text or table), text, embedding, text search vector.
- `conversations`: id, user id, title, created at.
- `messages`: id, conversation id, user id, role, content, citations (chunk ids plus stored snapshots as decided in the ADR), created at.

Every table that holds content carries `user_id` so isolation can be enforced and tested on every query.

## 11. Risks and mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Cross-user data leak | Critical. Breaks the core promise. | Server-side identity only, user filter inside every query, isolation tests, 404 for foreign ids, review of every data-layer function. |
| Hallucinated or wrong answers | High. Users act on answers. | Grounded prompt, relevance threshold, refusal path, server-built citations, eval set with unanswerable questions. |
| Table extraction errors | High. Silent wrong numbers. | Compare parsers on table-heavy samples, keep tables whole as Markdown, test cell lookups, document known limits. |
| Prompt injection from uploads | High. | Delimiters, no tools, output sanitising, injection fixtures. Residual risk stated in README. |
| Stale content after replace or delete | High. | Atomic version switch, hard delete of content, tests that search for removed text. |
| Provider data retention | Medium. Privacy expectations vs reality. | Choose providers with clear retention terms, disclose in README, keep content out of logs. |
| Cost and abuse (huge files, spam queries) | Medium. | Size and page limits, parser timeouts, rate limits, quotas. |
| Scope creep in 48 hours | Medium. | Strict Must list, build in vertical slices, cut Should items first. |
| Scanned or image-heavy documents give nothing | Medium. | Detect and tell the user. Documented limitation. |

## 12. Evaluation plan

Build a small fixture set (see section 5 of `docs/requirements.md`) and 20 to 30 questions covering: direct lookups, table cells, multi-page answers, unanswerable questions, general-knowledge bait, conflicting sources, version changes and an injection attempt. Record results in the README, including failures. Re-run after each major retrieval or prompt change.

## 13. Milestones (48-hour plan)

| Hours | Milestone |
|---|---|
| 0 to 2 | Repo, brief, requirements, PRD, threat model, rules committed. |
| 2 to 5 | Research and decision records. |
| 5 to 8 | Scaffold: monorepo, Docker Compose, schema, migrations. |
| 8 to 30 | Vertical slices: auth, ingestion, versioning, retrieval, chat with citations, delete, UI. |
| 30 to 40 | Evaluation set, adversarial checks, fixes, key tests. |
| 40 to 46 | Deployment or clean-machine run, README, AI setup notes, demo video. |
| 46 to 48 | Secret scan, fresh-clone run-through, submit. |

## 14. Open questions

1. How to treat chat messages that cite a deleted document: remove the turns or redact the citations.
2. DOCX in v1 or not.
3. Refuse before calling the model, or rely on a strict prompt, or both.
4. Where original files are stored.
5. Final upload limits.

These are tracked in `docs/decisions.md` and resolved during the research phase.
