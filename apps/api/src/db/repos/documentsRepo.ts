import crypto from 'node:crypto';
import type pg from 'pg';

export type VersionStatus = 'processing' | 'ready' | 'failed';

export interface DocumentSummary {
  id: string;
  displayName: string;
  activeVersionId: string | null;
  latestVersionId: string;
  versionNumber: number;
  activeVersionNumber: number | null;
  latestVersionNumber: number;
  status: VersionStatus;
  latestStatus: VersionStatus;
  isUpdating: boolean;
  failureReason: string | null;
  pageCount: number | null;
  progress: number;
  progressStage: string | null;
  createdAt: Date;
}

export interface CreateNewVersionInput {
  documentId: string;
  versionId?: string;
  fileReference: string;
  contentHash: string;
}

export interface InsertChunksResult {
  oldFileReference: string | null;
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
  active_version_id: string | null;
  created_at: Date;
  active_version_number: number | null;
  active_status: VersionStatus | null;
  active_page_count: number | null;
  latest_version_id: string;
  latest_version_number: number;
  latest_status: VersionStatus;
  latest_failure_reason: string | null;
  latest_page_count: number | null;
  latest_progress: number;
  latest_progress_stage: string | null;
}

const DOCUMENT_SUMMARY_SELECT = `SELECT d.id,
       d.display_name,
       d.active_version_id,
       d.created_at,
       av.version_number AS active_version_number,
       av.status AS active_status,
       av.page_count AS active_page_count,
       lv.id AS latest_version_id,
       lv.version_number AS latest_version_number,
       lv.status AS latest_status,
       lv.failure_reason AS latest_failure_reason,
       lv.page_count AS latest_page_count,
       lv.progress AS latest_progress,
       lv.progress_stage AS latest_progress_stage
FROM documents d
LEFT JOIN document_versions av
  ON av.id = d.active_version_id
 AND av.user_id = d.user_id
JOIN LATERAL (
  SELECT id, version_number, status, failure_reason, page_count, progress, progress_stage
  FROM document_versions v
  WHERE v.document_id = d.id AND v.user_id = d.user_id
  ORDER BY v.version_number DESC
  LIMIT 1
) lv ON true`;

function mapDocumentSummary(row: DocumentSummaryRow): DocumentSummary {
  return {
    id: row.id,
    displayName: row.display_name,
    activeVersionId: row.active_version_id,
    latestVersionId: row.latest_version_id,
    versionNumber: row.active_version_number ?? row.latest_version_number,
    activeVersionNumber: row.active_version_number,
    latestVersionNumber: row.latest_version_number,
    status: row.active_status ?? row.latest_status,
    latestStatus: row.latest_status,
    isUpdating: row.latest_status === 'processing' && row.active_version_id !== null,
    failureReason: row.latest_failure_reason,
    pageCount: row.active_page_count ?? row.latest_page_count,
    progress: row.latest_progress ?? 0,
    progressStage: row.latest_progress_stage ?? null,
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
      `INSERT INTO ingestion_jobs (version_id, user_id, status)
       VALUES ($1, $2, 'pending')`,
      [versionId, userId],
    );

    await client.query('COMMIT');

    return {
      id: docRow.id,
      displayName: input.displayName,
      activeVersionId: null,
      latestVersionId: versionId,
      versionNumber: 1,
      activeVersionNumber: null,
      latestVersionNumber: 1,
      status: 'processing',
      latestStatus: 'processing',
      isUpdating: false,
      failureReason: null,
      pageCount: null,
      progress: 0,
      progressStage: 'queued',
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
 * Lists all documents owned by userId along with their active and latest version status.
 */
export async function listDocuments(
  pool: pg.Pool,
  userId: string,
): Promise<DocumentSummary[]> {
  const result = await pool.query<DocumentSummaryRow>(
    `${DOCUMENT_SUMMARY_SELECT}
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
    `${DOCUMENT_SUMMARY_SELECT}
     WHERE d.id = $1 AND d.user_id = $2`,
    [documentId, userId],
  );

  const row = result.rows[0];
  return row ? mapDocumentSummary(row) : null;
}

/**
 * Finds an existing document owned by userId with the given displayName.
 */
export async function findDocumentByDisplayName(
  pool: pg.Pool,
  userId: string,
  displayName: string,
): Promise<DocumentSummary | null> {
  const result = await pool.query<DocumentSummaryRow>(
    `${DOCUMENT_SUMMARY_SELECT}
     WHERE d.user_id = $1 AND d.display_name = $2
     ORDER BY d.created_at DESC
     LIMIT 1`,
    [userId, displayName],
  );

  const row = result.rows[0];
  return row ? mapDocumentSummary(row) : null;
}

/**
 * Finds an existing non-failed document owned by userId whose latest or active
 * version has the given SHA-256 contentHash.
 */
export async function findDocumentByContentHash(
  pool: pg.Pool,
  userId: string,
  contentHash: string,
): Promise<DocumentSummary | null> {
  const result = await pool.query<DocumentSummaryRow>(
    `${DOCUMENT_SUMMARY_SELECT}
     WHERE d.user_id = $1
       AND EXISTS (
         SELECT 1
         FROM document_versions dv_match
         WHERE dv_match.document_id = d.id
           AND dv_match.user_id = $1
           AND dv_match.content_hash = $2
           AND dv_match.status <> 'failed'
       )
     ORDER BY d.created_at DESC
     LIMIT 1`,
    [userId, contentHash],
  );

  const row = result.rows[0];
  return row ? mapDocumentSummary(row) : null;
}

/**
 * Creates a new processing version and pending ingestion job for an existing
 * document owned by userId, leaving documents.active_version_id untouched.
 * Returns null if the document does not exist or is not owned by userId.
 */
export async function createNewVersionForDocument(
  pool: pg.Pool,
  userId: string,
  input: CreateNewVersionInput,
): Promise<DocumentSummary | null> {
  const versionId = input.versionId ?? crypto.randomUUID();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const docResult = await client.query<{ id: string }>(
      `SELECT id
       FROM documents
       WHERE id = $1 AND user_id = $2
       FOR UPDATE`,
      [input.documentId, userId],
    );
    if (!docResult.rows[0]) {
      await client.query('ROLLBACK');
      return null;
    }

    const verResult = await client.query<{ next_version: number }>(
      `SELECT COALESCE(MAX(version_number), 0) + 1 AS next_version
       FROM document_versions
       WHERE document_id = $1 AND user_id = $2`,
      [input.documentId, userId],
    );
    const nextVersion = verResult.rows[0]?.next_version ?? 1;

    await client.query(
      `INSERT INTO document_versions
         (id, document_id, user_id, version_number, file_reference, content_hash, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'processing')`,
      [
        versionId,
        input.documentId,
        userId,
        nextVersion,
        input.fileReference,
        input.contentHash,
      ],
    );

    await client.query(
      `INSERT INTO ingestion_jobs (version_id, user_id, status)
       VALUES ($1, $2, 'pending')`,
      [versionId, userId],
    );

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  return getDocumentById(pool, userId, input.documentId);
}

/**
 * Fetches the active version's storage reference (or latest version if no
 * active version is ready yet) for a document owned by userId.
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
     JOIN LATERAL (
       SELECT id, file_reference
       FROM document_versions
       WHERE document_id = d.id
         AND user_id = d.user_id
         AND (d.active_version_id IS NULL OR id = d.active_version_id)
       ORDER BY version_number DESC
       LIMIT 1
     ) v ON true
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
 * Re-queues the latest failed document version owned by userId for ingestion.
 */
export async function retryFailedVersion(
  pool: pg.Pool,
  userId: string,
  documentId: string,
): Promise<RetryVersionResult> {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const result = await client.query<{
      latest_version_id: string;
      latest_status: VersionStatus;
    }>(
      `SELECT v.id AS latest_version_id,
              v.status AS latest_status
       FROM documents d
       JOIN LATERAL (
         SELECT id, status
         FROM document_versions
         WHERE document_id = d.id AND user_id = d.user_id
         ORDER BY version_number DESC
         LIMIT 1
       ) v ON true
       WHERE d.id = $1 AND d.user_id = $2
       FOR UPDATE OF d`,
      [documentId, userId],
    );

    const row = result.rows[0];
    if (!row) {
      await client.query('ROLLBACK');
      return { outcome: 'not_found' };
    }

    if (row.latest_status !== 'failed') {
      await client.query('ROLLBACK');
      return { outcome: 'not_failed', status: row.latest_status };
    }

    await client.query(
      `UPDATE document_versions
       SET status = 'processing', failure_reason = NULL
       WHERE id = $1 AND user_id = $2`,
      [row.latest_version_id, userId],
    );

    await client.query(
      `INSERT INTO ingestion_jobs (version_id, user_id, status)
       VALUES ($1, $2, 'pending')`,
      [row.latest_version_id, userId],
    );

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  const document = await getDocumentById(pool, userId, documentId);
  if (!document) {
    return { outcome: 'not_found' };
  }

  return {
    outcome: 'requeued',
    document,
  };
}

/**
 * Inserts chunks for a version, marks it ready, promotes it to active_version_id,
 * and supersedes + removes chunks of any previously active version in one transaction.
 */
export async function insertChunksAndMarkReady(
  pool: pg.Pool,
  userId: string,
  input: InsertChunksAndMarkReadyInput,
): Promise<InsertChunksResult> {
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

    const docResult = await client.query<{ active_version_id: string | null }>(
      `SELECT active_version_id
       FROM documents
       WHERE id = $1 AND user_id = $2
       FOR UPDATE`,
      [input.documentId, userId],
    );
    const oldActiveVersionId = docResult.rows[0]?.active_version_id ?? null;

    await client.query(
      `UPDATE document_versions
       SET status = 'ready', failure_reason = NULL, page_count = $1, progress = 100, progress_stage = 'ready'
       WHERE id = $2 AND user_id = $3`,
      [input.pageCount, input.versionId, userId],
    );

    await client.query(
      `UPDATE documents
       SET active_version_id = $1
       WHERE id = $2 AND user_id = $3`,
      [input.versionId, input.documentId, userId],
    );

    let oldFileReference: string | null = null;
    if (oldActiveVersionId && oldActiveVersionId !== input.versionId) {
      const supersededResult = await client.query<{ file_reference: string }>(
        `UPDATE document_versions
         SET superseded_at = NOW()
         WHERE id = $1 AND user_id = $2
         RETURNING file_reference`,
        [oldActiveVersionId, userId],
      );
      oldFileReference = supersededResult.rows[0]?.file_reference ?? null;

      await client.query(
        `DELETE FROM chunks
         WHERE user_id = $1 AND version_id = $2`,
        [userId, oldActiveVersionId],
      );
    }

    await client.query('COMMIT');
    return { oldFileReference };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Updates real-time ingestion progress (0-100) and stage label for a version.
 */
export async function updateVersionProgress(
  pool: pg.Pool,
  userId: string,
  versionId: string,
  progress: number,
  progressStage: string,
): Promise<void> {
  const clamped = Math.max(0, Math.min(100, Math.round(progress)));
  await pool.query(
    `UPDATE document_versions
     SET progress = $1, progress_stage = $2
     WHERE id = $3 AND user_id = $4`,
    [clamped, progressStage, versionId, userId],
  );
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
     SET status = 'failed', failure_reason = $1, progress_stage = 'failed'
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

export interface DeleteDocumentResult {
  fileReferences: string[];
}

/**
 * Hard-deletes a document, its versions, chunks, ingestion jobs, citing messages
 * (and their immediately preceding user prompt), and empty conversations in one
 * transaction scoped to userId. Returns null if the document is not owned by userId.
 */
export async function deleteDocumentCompletely(
  pool: pg.Pool,
  userId: string,
  documentId: string,
): Promise<DeleteDocumentResult | null> {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const docResult = await client.query<{ id: string }>(
      `SELECT id
       FROM documents
       WHERE id = $1 AND user_id = $2
       FOR UPDATE`,
      [documentId, userId],
    );
    if (!docResult.rows[0]) {
      await client.query('ROLLBACK');
      return null;
    }

    const versionResult = await client.query<{
      id: string;
      file_reference: string;
    }>(
      `SELECT id, file_reference
       FROM document_versions
       WHERE document_id = $1 AND user_id = $2`,
      [documentId, userId],
    );
    const versionIds = versionResult.rows.map((row) => row.id);
    const fileReferences = versionResult.rows.map((row) => row.file_reference);

    const citingMessages = await client.query<{
      id: string;
      conversation_id: string;
      created_at: Date;
    }>(
      `SELECT id, conversation_id, created_at
       FROM messages
       WHERE user_id = $1
         AND citations @> $2::jsonb`,
      [userId, JSON.stringify([{ documentId }])],
    );

    const messageIdsToDelete = new Set<string>();
    for (const msg of citingMessages.rows) {
      messageIdsToDelete.add(msg.id);

      const prevUserMsg = await client.query<{ id: string }>(
        `SELECT id
         FROM messages
         WHERE conversation_id = $1
           AND user_id = $2
           AND role = 'user'
           AND created_at <= $3
         ORDER BY created_at DESC
         LIMIT 1`,
        [msg.conversation_id, userId, msg.created_at],
      );
      const userMsgId = prevUserMsg.rows[0]?.id;
      if (userMsgId) {
        messageIdsToDelete.add(userMsgId);
      }
    }

    if (messageIdsToDelete.size > 0) {
      await client.query(
        `DELETE FROM messages
         WHERE user_id = $1
           AND id = ANY($2::uuid[])`,
        [userId, Array.from(messageIdsToDelete)],
      );

      await client.query(
        `DELETE FROM conversations c
         WHERE c.user_id = $1
           AND NOT EXISTS (
             SELECT 1
             FROM messages m
             WHERE m.conversation_id = c.id
               AND m.user_id = c.user_id
           )`,
        [userId],
      );
    }

    await client.query(
      `DELETE FROM chunks
       WHERE document_id = $1 AND user_id = $2`,
      [documentId, userId],
    );

    if (versionIds.length > 0) {
      await client.query(
        `DELETE FROM ingestion_jobs
         WHERE user_id = $1
           AND version_id = ANY($2::uuid[])`,
        [userId, versionIds],
      );
    }

    await client.query(
      `DELETE FROM document_versions
       WHERE document_id = $1 AND user_id = $2`,
      [documentId, userId],
    );

    await client.query(
      `DELETE FROM documents
       WHERE id = $1 AND user_id = $2`,
      [documentId, userId],
    );

    await client.query('COMMIT');
    return { fileReferences };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Recovers ingestion jobs left in 'running' state after an unexpected
 * worker/container restart so documents do not stay stuck in 'processing'.
 * Jobs that have already reached maxAttempts are marked 'failed' with a
 * readable failure reason instead of looping forever.
 */
export async function resetStaleRunningJobs(
  pool: pg.Pool,
  maxAttempts = 3,
): Promise<number> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const exhausted = await client.query<{
      job_id: string;
      version_id: string;
      user_id: string;
    }>(
      `UPDATE ingestion_jobs
       SET status = 'failed',
           last_error = 'timeout',
           updated_at = NOW()
       WHERE status = 'running'
         AND attempts >= $1
       RETURNING id AS job_id, version_id, user_id`,
      [maxAttempts],
    );

    if (exhausted.rows.length > 0) {
      const versionIds = exhausted.rows.map((r) => r.version_id);
      await client.query(
        `UPDATE document_versions
         SET status = 'failed',
             failure_reason = 'Ingestion timed out or was interrupted after multiple attempts. Please retry.'
         WHERE id = ANY($1::uuid[])
           AND status = 'processing'`,
        [versionIds],
      );
    }

    const requeued = await client.query(
      `UPDATE ingestion_jobs
       SET status = 'pending', run_after = NOW(), updated_at = NOW()
       WHERE status = 'running'`,
    );

    await client.query('COMMIT');
    return exhausted.rows.length + (requeued.rowCount ?? 0);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
