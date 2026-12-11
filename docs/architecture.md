# Sourcebound Architecture & Execution Flows

Sourcebound is a multi-user, privacy-first RAG application built as a TypeScript monorepo (`apps/web` + `apps/api`) backed by PostgreSQL 16 (`pgvector` + `tsvector`) and a local Docker volume (`/data/uploads`).

---

## 1. High-Level System Architecture

```mermaid
flowchart LR
  User["Browser (Next.js App Router + SafeMarkdown + CSP)"]
  API["Express API (apps/api)"]
  Worker["Async Ingestion Worker (FOR UPDATE SKIP LOCKED)"]
  DB[("PostgreSQL 16 + pgvector + tsvector")]
  Vol[("Local Volume (/data/uploads)")]
  Emb["EmbeddingProvider (Voyage AI voyage-4 | Fake)"]
  LLM["LlmProvider (OpenAI | Gemini | Anthropic | Fake)"]

  User -->|"httpOnly SameSite=Lax cookie + Origin CSRF"| API
  API -->|"Parameterized SQL (scoped by user_id)"| DB
  API -->|"UUID-keyed files"| Vol
  API -->|"POST /chat (SSE stream)"| LLM
  API -->|"Query embedding"| Emb
  Worker -->|"Poll pending jobs"| DB
  Worker -->|"Read uploaded file"| Vol
  Worker -->|"Document chunk embeddings"| Emb
```

---

## 2. Document Upload & Async Ingestion Flow

```mermaid
sequenceDiagram
  autonumber
  participant C as Client (Web UI)
  participant A as Express API (/documents/upload)
  participant S as LocalFileStore (/data/uploads)
  participant D as PostgreSQL
  participant W as IngestionWorker

  C->>A: POST /documents/upload (multipart file, optional mode)
  A->>A: Validate session, size <= 25MB, magic bytes / UTF-8 / ZIP
  A->>D: Check duplicate display_name or content_hash (for user_id)
  A->>S: Save <userId>/<versionId>.<ext>
  A->>D: Insert document_version (status='processing') + ingestion_job
  A-->>C: 202 Accepted (UI polls status)

  W->>D: Claim next job (FOR UPDATE SKIP LOCKED)
  W->>S: Read file buffer
  W->>W: Parse (.pdf via pdfjs-dist, .txt/.md, or .docx via mammoth)
  W->>W: Page-aware + intact Markdown table chunking
  W->>W: Embed chunks (Voyage AI voyage-4, 1024-dim)
  W->>D: Transaction: insert chunks, mark version 'ready', swap active_version_id
  W->>S: Hard-delete superseded version file (if version update)
```

---

## 3. Grounded Hybrid Retrieval & Cited Chat Flow

```mermaid
sequenceDiagram
  autonumber
  participant C as Client (ChatWorkspace)
  participant A as Express API (/chat)
  participant D as PostgreSQL (pgvector + FTS)
  participant L as LlmProvider (OpenAI / Gemini / Anthropic)

  C->>A: POST /chat { question, conversationId?, documentId? }
  A->>D: Verify session + conversation/document ownership (user_id)
  A->>A: Enrich retrieval query with previous user turn (if follow-up)
  A->>D: hybridRetrieve: WHERE user_id=$1 AND version_id=active_version_id (RRF)
  alt Below RETRIEVAL_MIN_SCORE or 0 chunks
    A-->>C: SSE token + done ("I couldn't find this in your documents.")
  else Relevant chunks found
    A->>L: Stream prompt with <retrieved_chunk>, <conversation_history>, <question>
    L-->>A: Stream tokens with [chunk:<uuid>] markers
    A-->>C: Forward SSE token events
    A->>A: validateAndBuildCitations: drop fabricated IDs, map to [1]..[N]
    alt 0 valid citations remain
      A->>D: Persist fixed refusal message
      A-->>C: SSE done (refused=true, fixed refusal)
    else >= 1 valid citation
      A->>D: Persist user + assistant messages & server-built citations
      A-->>C: SSE done (rewritten answer + citation metadata)
    end
  end
```

---

## 4. Tenant Isolation & Hard Delete Invariants

```mermaid
flowchart TD
  Req["Authenticated Request"] --> Sess["Session Cookie -> user_id (never from body/query/header)"]
  Sess --> Repo["Repository Layer (every function requires userId)"]
  Repo --> Foreign{"Resource belongs to userId?"}
  Foreign -->|No| NotFound["404 Not Found (never 403)"]
  Foreign -->|Yes| Action["Allowed"]

  Del["DELETE /documents/:id"] --> Tx["Single DB Transaction"]
  Tx --> DelMsg["Delete citing assistant messages + paired user prompts"]
  Tx --> DelDoc["Delete chunks, document_versions, documents"]
  Tx --> Unlink["Unlink all version files from /data/uploads (3 retries)"]
```

