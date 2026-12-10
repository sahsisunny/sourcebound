import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Express } from 'express';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import {
  getDocumentById,
  resetStaleRunningJobs,
} from '../src/db/repos/documentsRepo.js';
import {
  FakeEmbeddingProvider,
  UnconfiguredEmbeddingProvider,
  type EmbeddingProvider,
} from '../src/providers/embeddings.js';
import { FakeLlmProvider } from '../src/providers/llm.js';
import { LocalFileStore } from '../src/storage/localStore.js';
import { processNextJob } from '../src/worker/ingestionWorker.js';
import { createTwoUsers, getTestPool } from './helpers/isolation.js';

describe('Ingestion job timeout and stale-job failure recovery', () => {
  let pool: pg.Pool;
  let app: Express;
  let tempDir: string;
  let fileStore: LocalFileStore;

  beforeAll(async () => {
    pool = await getTestPool();
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sb-timeout-'));
    fileStore = new LocalFileStore(tempDir);
    app = createApp({
      pool,
      checkDb: async () => true,
      enableRateLimit: false,
      fileStore,
      embeddingProvider: new FakeEmbeddingProvider(),
      llmProvider: new FakeLlmProvider(),
    });
  });

  afterAll(async () => {
    await pool.end();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('marks an overall timed-out job as failed with a readable reason', async () => {
    const { userA } = await createTwoUsers(app);
    const fixturePath = path.resolve(
      process.cwd(),
      '../../fixtures/sample-tables.pdf',
    );
    const pdfBuf = await fs.readFile(fixturePath);

    const uploadRes = await userA.agent
      .post('/documents/upload')
      .attach('file', pdfBuf, 'slow-doc.pdf')
      .expect(202);

    const docId = uploadRes.body.document.id as string;
    const versionId = uploadRes.body.document.latestVersionId as string;

    // Simulate that this is already attempt 3 (exhausting retries)
    await pool.query(
      `UPDATE ingestion_jobs SET attempts = 2 WHERE version_id = $1`,
      [versionId],
    );

    const slowEmbedder: EmbeddingProvider = {
      embed: async () => {
        await new Promise((resolve) => setTimeout(resolve, 250));
        return [];
      },
    };

    let doc = await getDocumentById(pool, userA.id, docId);
    for (let i = 0; i < 200 && doc?.status === 'processing'; i += 1) {
      const processed = await processNextJob({
        pool,
        fileStore,
        embeddingProvider: slowEmbedder,
        maxPages: 300,
        parseTimeoutMs: 5000,
        jobTimeoutMs: 40,
      });
      if (!processed) {
        break;
      }
      doc = await getDocumentById(pool, userA.id, docId);
    }

    expect(doc?.status).toBe('failed');
    expect(doc?.failureReason).toMatch(/timed out/i);
  });

  it('marks stale running jobs at maxAttempts as failed during recovery', async () => {
    const { userA } = await createTwoUsers(app);
    const pdfBuf = Buffer.from('%PDF-1.4\n% stuck-job\n%%EOF\n', 'utf8');

    const uploadRes = await userA.agent
      .post('/documents/upload')
      .attach('file', pdfBuf, 'stuck.pdf')
      .expect(202);

    const docId = uploadRes.body.document.id as string;
    const versionId = uploadRes.body.document.latestVersionId as string;

    await pool.query(
      `UPDATE ingestion_jobs
       SET status = 'running', attempts = 3
       WHERE version_id = $1`,
      [versionId],
    );

    const recovered = await resetStaleRunningJobs(pool, 3);
    expect(recovered).toBeGreaterThanOrEqual(1);

    const doc = await getDocumentById(pool, userA.id, docId);
    expect(doc?.status).toBe('failed');
    expect(doc?.failureReason).toMatch(/timed out|interrupted/i);
  });

  it('fails immediately without retrying when embedding provider is unconfigured', async () => {
    const { userA } = await createTwoUsers(app);
    const fixturePath = path.resolve(
      process.cwd(),
      '../../fixtures/sample-tables.pdf',
    );
    const pdfBuf = await fs.readFile(fixturePath);

    const uploadRes = await userA.agent
      .post('/documents/upload')
      .attach('file', pdfBuf, 'unconfigured-embed.pdf')
      .expect(202);

    const docId = uploadRes.body.document.id as string;

    let doc = await getDocumentById(pool, userA.id, docId);
    for (let i = 0; i < 200 && doc?.status === 'processing'; i += 1) {
      const processed = await processNextJob({
        pool,
        fileStore,
        embeddingProvider: new UnconfiguredEmbeddingProvider(),
        maxPages: 300,
        parseTimeoutMs: 5000,
      });
      if (!processed) {
        break;
      }
      doc = await getDocumentById(pool, userA.id, docId);
    }

    expect(doc?.status).toBe('failed');
    expect(doc?.failureReason).toMatch(/not configured/i);
  });
});

