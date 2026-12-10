import type pg from 'pg';
import {
  claimNextIngestionJob,
  completeIngestionJob,
  failIngestionJob,
  insertChunksAndMarkReady,
  markVersionFailed,
  updateVersionProgress,
} from '../db/repos/documentsRepo.js';
import {
  chunkParsedPages,
  type DocumentChunk,
} from '../ingestion/chunker.js';
import { parsePdfBuffer, PdfParseError } from '../ingestion/pdfParser.js';
import { parseAndChunkDocxBuffer } from '../ingestion/docxParser.js';
import { parseAndChunkTextBuffer } from '../ingestion/textParser.js';
import { logError, logInfo } from '../lib/logger.js';
import { ServiceUnavailableError } from '../lib/errors.js';
import type { EmbeddingProvider } from '../providers/embeddings.js';
import type { LocalFileStore } from '../storage/localStore.js';

const POLL_INTERVAL_MS = 500;
const MAX_TRANSIENT_ATTEMPTS = 3;
const DEFAULT_JOB_TIMEOUT_MS = 180_000;

export class IngestionTimeoutError extends Error {
  readonly code = 'timeout';
  constructor(timeoutMs: number) {
    super(
      `Ingestion timed out after ${Math.max(1, Math.round(timeoutMs / 1000))}s. Please retry.`,
    );
    this.name = 'IngestionTimeoutError';
  }
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          reject(new IngestionTimeoutError(timeoutMs));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export interface IngestionWorkerDeps {
  pool: pg.Pool;
  fileStore: LocalFileStore;
  embeddingProvider: EmbeddingProvider;
  maxPages: number;
  parseTimeoutMs: number;
  jobTimeoutMs?: number;
}

/**
 * Claims and processes the next pending ingestion job, returning true if a job
 * was found and processed or false if the queue was empty.
 */
export async function processNextJob(
  deps: IngestionWorkerDeps,
): Promise<boolean> {
  const job = await claimNextIngestionJob(deps.pool);
  if (!job) {
    return false;
  }

  const startedAt = Date.now();
  logInfo('ingestion.started', {
    jobId: job.jobId,
    documentId: job.documentId,
    versionId: job.versionId,
    userId: job.userId,
    attempt: job.attempts,
  });

  const jobTimeoutMs = deps.jobTimeoutMs ?? DEFAULT_JOB_TIMEOUT_MS;

  try {
    await withTimeout(
      (async () => {
        const parseStartedAt = Date.now();
        await updateVersionProgress(
          deps.pool,
          job.userId,
          job.versionId,
          10,
          'parsing',
        );
        const buffer = await deps.fileStore.readFile(job.fileReference);
        const lowerRef = job.fileReference.toLowerCase();
        const isTextOrMd =
          lowerRef.endsWith('.txt') || lowerRef.endsWith('.md');
        const isDocx = lowerRef.endsWith('.docx');

        let pageCount: number;
        let chunks: DocumentChunk[];

        if (isTextOrMd || isDocx) {
          const parsedDoc = isDocx
            ? await parseAndChunkDocxBuffer(buffer)
            : parseAndChunkTextBuffer(buffer);
          pageCount = parsedDoc.pageCount;
          chunks = parsedDoc.chunks;
          logInfo('ingestion.parsed', {
            jobId: job.jobId,
            documentId: job.documentId,
            versionId: job.versionId,
            pageCount,
            durationMs: Date.now() - parseStartedAt,
          });
          await updateVersionProgress(
            deps.pool,
            job.userId,
            job.versionId,
            35,
            'chunking',
          );
        } else {
          const parsed = await parsePdfBuffer(buffer, {
            maxPages: deps.maxPages,
            timeoutMs: deps.parseTimeoutMs,
          });
          pageCount = parsed.pageCount;
          logInfo('ingestion.parsed', {
            jobId: job.jobId,
            documentId: job.documentId,
            versionId: job.versionId,
            pageCount,
            durationMs: Date.now() - parseStartedAt,
          });

          await updateVersionProgress(
            deps.pool,
            job.userId,
            job.versionId,
            35,
            'chunking',
          );
          chunks = chunkParsedPages(parsed.pages);
          if (chunks.length === 0) {
            throw new PdfParseError(
              'scanned',
              'No readable text found. This appears to be a scanned or image-only PDF.',
            );
          }
        }
        logInfo('ingestion.chunked', {
          jobId: job.jobId,
          documentId: job.documentId,
          versionId: job.versionId,
          chunkCount: chunks.length,
        });

        const embedStartedAt = Date.now();
        await updateVersionProgress(
          deps.pool,
          job.userId,
          job.versionId,
          45,
          'embedding',
        );
        const embeddings = await deps.embeddingProvider.embed(
          chunks.map((c) => c.text),
          'document',
          async (completed, total) => {
            const pct = 45 + Math.round((completed / Math.max(1, total)) * 45);
            await updateVersionProgress(
              deps.pool,
              job.userId,
              job.versionId,
              pct,
              'embedding',
            );
          },
        );
        logInfo('ingestion.embedded', {
          jobId: job.jobId,
          documentId: job.documentId,
          versionId: job.versionId,
          embeddingCount: embeddings.length,
          durationMs: Date.now() - embedStartedAt,
        });
        await updateVersionProgress(
          deps.pool,
          job.userId,
          job.versionId,
          95,
          'saving',
        );
        const chunksWithEmbeddings = chunks.map((chunk, idx) => {
          const embedding = embeddings[idx];
          if (!embedding) {
            throw new Error('Embedding count mismatch');
          }
          return {
            ...chunk,
            embedding,
          };
        });

        const { oldFileReference } = await insertChunksAndMarkReady(
          deps.pool,
          job.userId,
          {
            documentId: job.documentId,
            versionId: job.versionId,
            pageCount,
            chunks: chunksWithEmbeddings,
          },
        );

        await completeIngestionJob(deps.pool, job.jobId);

        if (oldFileReference) {
          await deps.fileStore.deleteFile(oldFileReference);
        }

        logInfo('ingestion.completed', {
          jobId: job.jobId,
          documentId: job.documentId,
          versionId: job.versionId,
          userId: job.userId,
          pageCount,
          chunkCount: chunks.length,
          durationMs: Date.now() - startedAt,
        });
      })(),
      jobTimeoutMs,
    );
  } catch (err) {
    const durationMs = Date.now() - startedAt;

    if (err instanceof PdfParseError || err instanceof ServiceUnavailableError) {
      await markVersionFailed(deps.pool, job.userId, {
        versionId: job.versionId,
        reason: err.message,
      });
      await failIngestionJob(deps.pool, job.jobId, err.code, false);

      logError('ingestion.failed', {
        jobId: job.jobId,
        documentId: job.documentId,
        versionId: job.versionId,
        userId: job.userId,
        errorCode: err.code,
        retryable: false,
        durationMs,
      });
      return true;
    }

    const errorCode =
      err instanceof IngestionTimeoutError
        ? err.code
        : err instanceof Error
          ? err.name
          : 'UNKNOWN_ERROR';
    const retryable = job.attempts < MAX_TRANSIENT_ATTEMPTS;

    if (!retryable) {
      await markVersionFailed(deps.pool, job.userId, {
        versionId: job.versionId,
        reason:
          err instanceof IngestionTimeoutError
            ? err.message
            : 'Document processing failed. Please retry the upload.',
      });
    }
    await failIngestionJob(deps.pool, job.jobId, errorCode, retryable);

    logError('ingestion.failed', {
      jobId: job.jobId,
      documentId: job.documentId,
      versionId: job.versionId,
      userId: job.userId,
      errorCode,
      retryable,
      durationMs,
    });
  }

  return true;
}

/**
 * Starts a polling background ingestion worker and returns a stop handle.
 */
export function startIngestionWorker(deps: IngestionWorkerDeps): {
  stop: () => void;
} {
  let stopped = false;
  let running = false;

  const timer = setInterval(() => {
    if (stopped || running) {
      return;
    }
    running = true;
    void processNextJob(deps)
      .catch((err: unknown) => {
        logError('ingestion.worker_tick_error', {
          errorCode: err instanceof Error ? err.name : 'UNKNOWN_ERROR',
        });
      })
      .finally(() => {
        running = false;
      });
  }, POLL_INTERVAL_MS);

  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
  };
}
