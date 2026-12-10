import crypto from 'node:crypto';
import type pg from 'pg';

export type VersionStatus = 'processing' | 'ready' | 'failed';

export interface DocumentSummary {
  id: string;
  displayName: string;
  activeVersionId: string;
  versionNumber: number;
  status: VersionStatus;
  failureReason: string | null;
  pageCount: number | null;
  createdAt: Date;
}

export interface CreateDocumentInput {
  versionId?: string;
  displayName: string;
  fileReference: string;
  contentHash: string;
}

export interface ActiveVersionFile {
  documentId: string;
  displayName: string;
  versionId: string;
  fileReference: string;
}

export type RetryVersionResult =
  | { outcome: 'not_found' }
  | { outcome: 'not_failed'; status: VersionStatus }
  | { outcome: 'requeued'; document: DocumentSummary };

export interface ChunkInsertInput {
  pageStart: number;
  pageEnd: number;
  kind: 'text' | 'table';
  text: string;
  embedding: number[];
}

export interface InsertChunksAndMarkReadyInput {
  documentId: string;
  versionId: string;
  pageCount: number;
  chunks: ChunkInsertInput[];
}

export interface MarkVersionFailedInput {
  versionId: string;
  reason: string;
}

export interface ClaimedIngestionJob {
  jobId: string;
  versionId: string;
  documentId: string;
  userId: string;
  fileReference: string;
  attempts: number;
}

interface DocumentSummaryRow {
  id: string;
  display_name: string;
  active_version_id: string;
  version_number: number;
  status: VersionStatus;
  failure_reason: string | null;
  page_count: number | null;
  created_at: Date;
}

function mapDocumentSummary(row: DocumentSummaryRow): DocumentSummary {
  return {
    id: row.id,
    displayName: row.display_name,
    activeVersionId: row.active_version_id,
    versionNumber: row.version_number,
    status: row.status,
    failureReason: row.failure_reason,
    pageCount: row.page_count,
    createdAt: row.created_at,
  };
}

function formatPgVector(embedding: number[]): string {
  return `[${embedding.join(',')}]`;
}

/**
 * Creates a document, its initial processing version, and a pending
 * ingestion job in a single transaction scoped to userId.
 */
export async function createDocumentWithVersion(
  pool: pg.Pool,
  userId: string,
  input: CreateDocumentInput,
): Promise<DocumentSummary> {
  const versionId = input.versionId ?? crypto.randomUUID();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const docResult = await client.query<{ id: string; created_at: Date }>(
      `INSERT INTO documents (user_id, display_name)
       VALUES ($1, $2)
       RETURNING id, created_at`,
      [userId, input.displayName],
    );
    const docRow = docResult.rows[0];
    if (!docRow) {
      throw new Error('Failed to insert document record');
    }

    await client.query(
      `INSERT INTO document_versions
         (id, document_id, user_id, version_number, file_reference, content_hash, status)
       VALUES ($1, $2, $3, 1, $4, $5, 'processing')`,
      [
        versionId,
        docRow.id,
        userId,
        input.fileReference,
        input.contentHash,
      ],
    );

    await client.query(
      `UPDATE documents
       SET active_version_id = $1
       WHERE id = $2 AND user_id = $3`,
      [versionId, docRow.id, userId],
    );

    await client.query(
      `INSERT INTO ingestion_jobs (version_id, user_id, status)
       VALUES ($1, $2, 'pending')`,
      [versionId, userId],
    );

    await client.query('COMMIT');

    return {
      id: docRow.id,
      displayName: input.displayName,
      activeVersionId: versionId,
      versionNumber: 1,
      status: 'processing',
      failureReason: null,
      pageCount: null,
      createdAt: docRow.created_at,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Lists all documents owned by userId along with their active version status.
 */
export async function listDocuments(
  pool: pg.Pool,
  userId: string,
): Promise<DocumentSummary[]> {
  const result = await pool.query<DocumentSummaryRow>(
    `SELECT d.id,
            d.display_name,
            d.active_version_id,
            v.version_number,
            v.status,
            v.failure_reason,
            v.page_count,
            d.created_at
     FROM documents d
     JOIN document_versions v
       ON v.id = d.active_version_id
      AND v.user_id = d.user_id
     WHERE d.user_id = $1
     ORDER BY d.created_at DESC`,
    [userId],
  );

  return result.rows.map(mapDocumentSummary);
}

/**
 * Fetches a single document owned by userId, or null if not found.
 */
export async function getDocumentById(
  pool: pg.Pool,
  userId: string,
  documentId: string,
): Promise<DocumentSummary | null> {
  const result = await pool.query<DocumentSummaryRow>(
    `SELECT d.id,
            d.display_name,
            d.active_version_id,
            v.version_number,
            v.status,
            v.failure_reason,
            v.page_count,
            d.created_at
     FROM documents d
     JOIN document_versions v
       ON v.id = d.active_version_id
      AND v.user_id = d.user_id
     WHERE d.id = $1 AND d.user_id = $2`,
    [documentId, userId],
  );

  const row = result.rows[0];
  return row ? mapDocumentSummary(row) : null;
}

/**
 * Fetches the active version's storage reference for a document owned by userId.
 */
export async function getActiveVersionFile(
  pool: pg.Pool,
  userId: string,
  documentId: string,
): Promise<ActiveVersionFile | null> {
  const result = await pool.query<{
    document_id: string;
    display_name: string;
    version_id: string;
    file_reference: string;
  }>(
    `SELECT d.id AS document_id,
            d.display_name,
            v.id AS version_id,
            v.file_reference
     FROM documents d
     JOIN document_versions v
       ON v.id = d.active_version_id
      AND v.user_id = d.user_id
     WHERE d.id = $1 AND d.user_id = $2`,
    [documentId, userId],
  );

  const row = result.rows[0];
  if (!row) {
    return null;
  }

  return {
    documentId: row.document_id,
    displayName: row.display_name,
    versionId: row.version_id,
    fileReference: row.file_reference,
  };
}

/**
 * Re-queues a failed active document version owned by userId for ingestion.
 */
export async function retryFailedVersion(
  pool: pg.Pool,
  userId: string,
  documentId: string,
): Promise<RetryVersionResult> {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const result = await client.query<DocumentSummaryRow>(
      `SELECT d.id,
              d.display_name,
              d.active_version_id,
              v.version_number,
              v.status,
              v.failure_reason,
              v.page_count,
              d.created_at
       FROM documents d
       JOIN document_versions v
         ON v.id = d.active_version_id
        AND v.user_id = d.user_id
       WHERE d.id = $1 AND d.user_id = $2
       FOR UPDATE OF v`,
      [documentId, userId],
    );

    const row = result.rows[0];
    if (!row) {
      await client.query('ROLLBACK');
      return { outcome: 'not_found' };
    }

    if (row.status !== 'failed') {
      await client.query('ROLLBACK');
      return { outcome: 'not_failed', status: row.status };
    }

    await client.query(
      `UPDATE document_versions
       SET status = 'processing', failure_reason = NULL
       WHERE id = $1 AND user_id = $2`,
      [row.active_version_id, userId],
    );

    await client.query(
      `INSERT INTO ingestion_jobs (version_id, user_id, status)
       VALUES ($1, $2, 'pending')`,
      [row.active_version_id, userId],
    );

    await client.query('COMMIT');

    return {
      outcome: 'requeued',
      document: {
        ...mapDocumentSummary(row),
        status: 'processing',
        failureReason: null,
      },
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Replaces chunks for a version and marks the version as ready in one transaction.
 */
export async function insertChunksAndMarkReady(
  pool: pg.Pool,
  userId: string,
  input: InsertChunksAndMarkReadyInput,
): Promise<void> {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    await client.query(
      `DELETE FROM chunks
       WHERE version_id = $1 AND user_id = $2`,
      [input.versionId, userId],
    );

    for (const chunk of input.chunks) {
      await client.query(
        `INSERT INTO chunks
           (version_id, document_id, user_id, page_start, page_end, kind, text, embedding)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::vector)`,
        [
          input.versionId,
          input.documentId,
          userId,
          chunk.pageStart,
          chunk.pageEnd,
          chunk.kind,
          chunk.text,
          formatPgVector(chunk.embedding),
        ],
      );
    }

    await client.query(
      `UPDATE document_versions
       SET status = 'ready', failure_reason = NULL, page_count = $1
       WHERE id = $2 AND user_id = $3`,
      [input.pageCount, input.versionId, userId],
    );

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Marks a document version as failed with a user-readable failure reason.
 */
export async function markVersionFailed(
  pool: pg.Pool,
  userId: string,
  input: MarkVersionFailedInput,
): Promise<void> {
  await pool.query(
    `UPDATE document_versions
     SET status = 'failed', failure_reason = $1
     WHERE id = $2 AND user_id = $3`,
    [input.reason, input.versionId, userId],
  );
}

/**
 * Claims the next pending ingestion job using SKIP LOCKED so multiple workers
 * do not process the same job concurrently.
 */
export async function claimNextIngestionJob(
  pool: pg.Pool,
): Promise<ClaimedIngestionJob | null> {
  const result = await pool.query<{
    job_id: string;
    version_id: string;
    document_id: string;
    user_id: string;
    file_reference: string;
    attempts: number;
  }>(
    `WITH next_job AS (
       SELECT id
       FROM ingestion_jobs
       WHERE status = 'pending' AND run_after <= NOW()
       ORDER BY created_at ASC
       LIMIT 1
       FOR UPDATE SKIP LOCKED
     ),
     updated AS (
       UPDATE ingestion_jobs j
       SET status = 'running',
           attempts = j.attempts + 1,
           updated_at = NOW()
       FROM next_job
       WHERE j.id = next_job.id
       RETURNING j.id, j.version_id, j.user_id, j.attempts
     )
     SELECT u.id AS job_id,
            u.version_id,
            v.document_id,
            u.user_id,
            v.file_reference,
            u.attempts
     FROM updated u
     JOIN document_versions v
       ON v.id = u.version_id
      AND v.user_id = u.user_id`,
  );

  const row = result.rows[0];
  if (!row) {
    return null;
  }

  return {
    jobId: row.job_id,
    versionId: row.version_id,
    documentId: row.document_id,
    userId: row.user_id,
    fileReference: row.file_reference,
    attempts: row.attempts,
  };
}

/**
 * Marks an ingestion job as done.
 */
export async function completeIngestionJob(
  pool: pg.Pool,
  jobId: string,
): Promise<void> {
  await pool.query(
    `UPDATE ingestion_jobs
     SET status = 'done', updated_at = NOW()
     WHERE id = $1`,
    [jobId],
  );
}

/**
 * Marks an ingestion job as failed, or re-queues it if retryable.
 */
export async function failIngestionJob(
  pool: pg.Pool,
  jobId: string,
  errorMsg: string,
  retryable: boolean,
): Promise<void> {
  if (retryable) {
    await pool.query(
      `UPDATE ingestion_jobs
       SET status = 'pending',
           last_error = $2,
           run_after = NOW() + INTERVAL '5 seconds',
           updated_at = NOW()
       WHERE id = $1`,
      [jobId, errorMsg],
    );
    return;
  }

  await pool.query(
    `UPDATE ingestion_jobs
     SET status = 'failed',
         last_error = $2,
         updated_at = NOW()
     WHERE id = $1`,
    [jobId, errorMsg],
  );
}
