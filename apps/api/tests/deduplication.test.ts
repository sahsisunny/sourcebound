import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Express } from 'express';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { insertChunksAndMarkReady } from '../src/db/repos/documentsRepo.js';
import { hybridRetrieve } from '../src/db/repos/retrievalRepo.js';
import { FakeEmbeddingProvider } from '../src/providers/embeddings.js';
import { FakeLlmProvider } from '../src/providers/llm.js';
import { LocalFileStore } from '../src/storage/localStore.js';
import { createTwoUsers, getTestPool } from './helpers/isolation.js';

function buildPdfBuffer(label: string): Buffer {
  return Buffer.from(`%PDF-1.4\n% ${label}\n%%EOF\n`, 'utf8');
}

describe('Document deduplication and top-k chunk dedup', () => {
  let pool: pg.Pool;
  let app: Express;
  let tempDir: string;
  const embedder = new FakeEmbeddingProvider();

  beforeAll(async () => {
    pool = await getTestPool();
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sb-dedup-'));
    app = createApp({
      pool,
      checkDb: async () => true,
      enableRateLimit: false,
      fileStore: new LocalFileStore(tempDir),
      embeddingProvider: embedder,
      llmProvider: new FakeLlmProvider(),
    });
  });

  afterAll(async () => {
    await pool.end();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('flags DUPLICATE_NAME with identicalContent and DUPLICATE_CONTENT for different names', async () => {
    const { userA } = await createTwoUsers(app);
    const pdfBuf = buildPdfBuffer('Quarterly revenue increased by 18 percent.');

    const first = await userA.agent
      .post('/documents/upload')
      .attach('file', pdfBuf, 'report.pdf')
      .expect(202);

    expect(first.body.document.displayName).toBe('report.pdf');

    // Same name, same content -> DUPLICATE_NAME + identicalContent: true
    const sameName = await userA.agent
      .post('/documents/upload')
      .attach('file', pdfBuf, 'report.pdf')
      .expect(409);

    expect(sameName.body.code).toBe('DUPLICATE_NAME');
    expect(sameName.body.identicalContent).toBe(true);

    // Different name, identical content -> DUPLICATE_CONTENT
    const diffName = await userA.agent
      .post('/documents/upload')
      .attach('file', pdfBuf, 'report-copy.pdf')
      .expect(409);

    expect(diffName.body.code).toBe('DUPLICATE_CONTENT');
    expect(diffName.body.identicalContent).toBe(true);
  });

  it('deduplicates identical chunk text so duplicate documents do not fill top_k', async () => {
    const { userA } = await createTwoUsers(app);
    const pdfA = buildPdfBuffer('Alpha financial summary table.');
    const pdfB = buildPdfBuffer('Alpha financial summary table.');

    const upA = await userA.agent
      .post('/documents/upload')
      .attach('file', pdfA, 'summary.pdf')
      .expect(202);

    const upB = await userA.agent
      .post('/documents/upload')
      .field('mode', 'keep_both')
      .attach('file', pdfB, 'summary.pdf')
      .expect(202);

    const dupText = 'Quarterly revenue reached $4.2M in Q3 2025.';
    const uniqueText = 'Operating margin improved to 22 percent in Q3 2025.';
    const [dupVec, uniqVec] = await embedder.embed([dupText, uniqueText]);
    if (!dupVec || !uniqVec) {
      throw new Error('Expected embeddings');
    }

    await insertChunksAndMarkReady(pool, userA.id, {
      documentId: upA.body.document.id as string,
      versionId: upA.body.document.latestVersionId as string,
      pageCount: 1,
      chunks: [
        {
          pageStart: 1,
          pageEnd: 1,
          chunkIndex: 0,
          kind: 'text',
          text: dupText,
          embedding: dupVec,
        },
        {
          pageStart: 1,
          pageEnd: 1,
          chunkIndex: 1,
          kind: 'text',
          text: uniqueText,
          embedding: uniqVec,
        },
      ],
    });

    await insertChunksAndMarkReady(pool, userA.id, {
      documentId: upB.body.document.id as string,
      versionId: upB.body.document.latestVersionId as string,
      pageCount: 1,
      chunks: [
        {
          pageStart: 1,
          pageEnd: 1,
          chunkIndex: 0,
          kind: 'text',
          text: dupText,
          embedding: dupVec,
        },
      ],
    });

    const [queryVec] = await embedder.embed(['quarterly revenue margin']);
    if (!queryVec) {
      throw new Error('Expected query embedding');
    }

    const results = await hybridRetrieve(pool, userA.id, {
      queryText: 'quarterly revenue margin',
      queryEmbedding: queryVec,
      topK: 2,
    });

    expect(results).toHaveLength(2);
    const texts = results.map((r) => r.text);
    expect(new Set(texts).size).toBe(2);
    expect(texts).toContain(dupText);
    expect(texts).toContain(uniqueText);
  });
});

