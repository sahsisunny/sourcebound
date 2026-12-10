import type pg from 'pg';
import { createApp } from './app.js';
import { getEnv } from './config/env.js';
import { runMigrations } from './db/migrate.js';
import { getPool } from './db/pool.js';
import { resetStaleRunningJobs } from './db/repos/documentsRepo.js';
import { createEmbeddingProvider } from './providers/embeddings.js';
import { createLlmProvider } from './providers/llm.js';
import { LocalFileStore } from './storage/localStore.js';
import { logInfo } from './lib/logger.js';
import { startIngestionWorker } from './worker/ingestionWorker.js';

const MAX_MIGRATION_ATTEMPTS = 10;
const MIGRATION_RETRY_DELAY_MS = 2000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function runMigrationsWithRetry(pool: pg.Pool): Promise<void> {
  for (let attempt = 1; attempt <= MAX_MIGRATION_ATTEMPTS; attempt += 1) {
    try {
      const applied = await runMigrations(pool);
      console.log(`Migrations ready (applied: ${applied.length})`);
      return;
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code: unknown }).code)
          : 'UNKNOWN';
      console.warn(
        `Database migration attempt ${attempt}/${MAX_MIGRATION_ATTEMPTS} failed (code=${code})`,
      );
      if (attempt === MAX_MIGRATION_ATTEMPTS) {
        throw err;
      }
      await sleep(MIGRATION_RETRY_DELAY_MS);
    }
  }
}

async function main(): Promise<void> {
  const env = getEnv();
  const pool = getPool();

  await runMigrationsWithRetry(pool);
  const resetCount = await resetStaleRunningJobs(pool);
  if (resetCount > 0) {
    console.log(`Re-queued ${resetCount} stale ingestion job(s)`);
  }

  const fileStore = new LocalFileStore(env.UPLOAD_DIR);
  const embeddingProvider = createEmbeddingProvider(env);
  const llmProvider = createLlmProvider(env);

  logInfo('api.providers_configured', {
    nodeEnv: env.NODE_ENV,
    llmProvider: env.LLM_PROVIDER,
    llmModel: env.LLM_MODEL,
    llmKeyConfigured: Boolean(env.LLM_API_KEY),
    embeddingProvider: env.EMBEDDING_PROVIDER,
    embeddingModel: env.EMBEDDING_MODEL,
    voyageKeyConfigured: Boolean(env.VOYAGE_API_KEY),
    topK: env.RETRIEVAL_TOP_K,
    minScore: env.RETRIEVAL_MIN_SCORE,
  });

  const app = createApp({
    pool,
    webOrigin: env.WEB_ORIGIN,
    isProd: env.NODE_ENV === 'production',
    enableRateLimit: true,
    fileStore,
    maxUploadMb: env.MAX_UPLOAD_MB,
    embeddingProvider,
    llmProvider,
    retrievalTopK: env.RETRIEVAL_TOP_K,
    retrievalMinScore: env.RETRIEVAL_MIN_SCORE,
    checkDb: async () => {
      try {
        await pool.query('SELECT 1');
        return true;
      } catch {
        return false;
      }
    },
  });

  const worker = startIngestionWorker({
    pool,
    fileStore,
    embeddingProvider,
    maxPages: env.MAX_PDF_PAGES,
    parseTimeoutMs: env.PARSE_TIMEOUT_MS,
  });

  const server = app.listen(env.API_PORT, () => {
    console.log(`@sourcebound/api listening on port ${env.API_PORT}`);
  });

  const shutdown = (): void => {
    worker.stop();
    server.close(() => {
      void pool.end();
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : 'Startup failure';
  console.error('Failed to start API:', message);
  process.exit(1);
});
