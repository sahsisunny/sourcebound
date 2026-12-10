import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Express } from 'express';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { REFUSAL_MESSAGE } from '../src/chat/chatService.js';
import { FakeEmbeddingProvider } from '../src/providers/embeddings.js';
import { FakeLlmProvider } from '../src/providers/llm.js';
import { LocalFileStore } from '../src/storage/localStore.js';
import { processNextJob } from '../src/worker/ingestionWorker.js';
import { createTwoUsers, getTestPool } from './helpers/isolation.js';

const FIXTURES_DIR = path.resolve(process.cwd(), '../../fixtures');

interface SseDonePayload {
  conversationId: string;
  messageId: string;
  answer: string;
  citations: Array<{
    chunkId: string;
    documentId: string;
    documentName: string;
    versionNumber: number;
    pageStart: number;
    pageEnd: number;
    snippet: string;
    superseded: boolean;
  }>;
}

async function readFixture(name: string): Promise<Buffer> {
  return fs.readFile(path.join(FIXTURES_DIR, name));
}

function parseSseEvents(raw: string): Array<{ event: string; data: unknown }> {
  const blocks = raw.split('\n\n').filter((b) => b.trim().length > 0);
  const events: Array<{ event: string; data: unknown }> = [];
  for (const block of blocks) {
    let event = 'message';
    let dataLine = '';
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) {
        event = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLine = line.slice(5).trim();
      }
    }
    if (dataLine.length > 0) {
      events.push({ event, data: JSON.parse(dataLine) as unknown });
    }
  }
  return events;
}

async function drainIngestionQueue(
  pool: pg.Pool,
  fileStore: LocalFileStore,
  embeddingProvider: FakeEmbeddingProvider,
): Promise<number> {
  let count = 0;
  while (
    await processNextJob({
      pool,
      fileStore,
      embeddingProvider,
      maxPages: 300,
      parseTimeoutMs: 30000,
    })
  ) {
    count += 1;
  }
  return count;
}

async function countFilesInDir(dir: string): Promise<number> {
  let entries: Array<{ name: string; isDirectory: () => boolean }>;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (
      typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      (err as { code: unknown }).code === 'ENOENT'
    ) {
      return 0;
    }
    throw err;
  }

  let total = 0;
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      total += await countFilesInDir(fullPath);
    } else {
      total += 1;
    }
  }
  return total;
}

describe('Slice 5: Hard Delete + Account Delete', () => {
  let pool: pg.Pool;
  let app: Express;
  let tempDir: string;
  let fileStore: LocalFileStore;
  const embeddingProvider = new FakeEmbeddingProvider(1536);

  beforeAll(async () => {
    pool = await getTestPool();
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sb-slice5-'));
    fileStore = new LocalFileStore(tempDir);
    app = createApp({
      pool,
      webOrigin: 'http://localhost:3000',
      isProd: false,
      enableRateLimit: false,
      fileStore,
      maxUploadMb: 10,
      embeddingProvider,
      llmProvider: new FakeLlmProvider(),
      retrievalTopK: 8,
      retrievalMinScore: 0,
      checkDb: async () => {
        await pool.query('SELECT 1');
        return true;
      },
    });
  });

  afterAll(async () => {
    await pool.end();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('DEL-2, DEL-3, DEL-4: deleting a document removes all DB rows, files, citing messages, and subsequent chat refuses', async () => {
    const { userA } = await createTwoUsers(app);
    const pdfBuf = await readFixture('sample-tables.pdf');

    const uploadRes = await userA.agent
      .post('/documents/upload')
      .attach('file', pdfBuf, 'sample-tables.pdf');
    expect(uploadRes.status).toBe(202);
    const docId = uploadRes.body.document.id as string;

    await drainIngestionQueue(pool, fileStore, embeddingProvider);
    expect(await countFilesInDir(path.join(tempDir, userA.id))).toBe(1);

    const chatRes = await userA.agent
      .post('/chat')
      .send({ question: 'Who is Elena Vance?' });
    expect(chatRes.status).toBe(200);
    const doneEvent = parseSseEvents(chatRes.text).find((e) => e.event === 'done');
    expect(doneEvent).toBeDefined();
    const doneData = doneEvent!.data as SseDonePayload;
    expect(doneData.citations.length).toBeGreaterThan(0);
    expect(doneData.citations.some((c) => c.documentId === docId)).toBe(true);

    const delRes = await userA.agent.delete(`/documents/${docId}`);
    expect(delRes.status).toBe(204);

    const tables = [
      'documents',
      'document_versions',
      'chunks',
      'ingestion_jobs',
      'messages',
      'conversations',
    ] as const;

    for (const table of tables) {
      const res = await pool.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM ${table} WHERE user_id = $1`,
        [userA.id],
      );
      expect(Number(res.rows[0]?.count ?? -1)).toBe(0);
    }

    expect(await countFilesInDir(path.join(tempDir, userA.id))).toBe(0);

    const afterChatRes = await userA.agent
      .post('/chat')
      .send({ question: 'Who is Elena Vance?' });
    expect(afterChatRes.status).toBe(200);
    const afterDone = parseSseEvents(afterChatRes.text).find(
      (e) => e.event === 'done',
    );
    expect(afterDone).toBeDefined();
    const afterData = afterDone!.data as SseDonePayload;
    expect(afterData.answer).toBe(REFUSAL_MESSAGE);
    expect(afterData.citations).toEqual([]);
  });

  it('DEL-5: retries file deletion 3 times and returns 500 if storage deletion fails', async () => {
    const { userA } = await createTwoUsers(app);
    const pdfBuf = await readFixture('sample-tables.pdf');

    const uploadRes = await userA.agent
      .post('/documents/upload')
      .attach('file', pdfBuf, 'retry-delete.pdf');
    expect(uploadRes.status).toBe(202);
    const docId = uploadRes.body.document.id as string;

    await drainIngestionQueue(pool, fileStore, embeddingProvider);

    const deleteSpy = vi
      .spyOn(fileStore, 'deleteFile')
      .mockRejectedValue(new Error('EACCES: permission denied'));

    try {
      const delRes = await userA.agent.delete(`/documents/${docId}`);
      expect(delRes.status).toBe(500);
      expect(delRes.body).toEqual({
        error:
          'Document removed from library, but file deletion failed. Please retry.',
      });
      expect(deleteSpy).toHaveBeenCalledTimes(3);
    } finally {
      deleteSpy.mockRestore();
    }
  });

  it('DEL-6: DELETE /auth/account removes user, docs, chunks, files, and invalidates session', async () => {
    const { userA } = await createTwoUsers(app);
    const pdfBuf = await readFixture('sample-tables.pdf');

    const uploadRes = await userA.agent
      .post('/documents/upload')
      .attach('file', pdfBuf, 'account-delete.pdf');
    expect(uploadRes.status).toBe(202);

    await drainIngestionQueue(pool, fileStore, embeddingProvider);
    expect(await countFilesInDir(path.join(tempDir, userA.id))).toBe(1);

    const chatRes = await userA.agent
      .post('/chat')
      .send({ question: 'Who is Elena Vance?' });
    expect(chatRes.status).toBe(200);

    const delRes = await userA.agent.delete('/auth/account');
    expect(delRes.status).toBe(204);

    const meRes = await userA.agent.get('/auth/me');
    expect(meRes.status).toBe(401);

    const userRes = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM users WHERE id = $1`,
      [userA.id],
    );
    expect(Number(userRes.rows[0]?.count ?? -1)).toBe(0);

    const userScopedTables = [
      'sessions',
      'documents',
      'document_versions',
      'chunks',
      'ingestion_jobs',
      'messages',
      'conversations',
    ] as const;

    for (const table of userScopedTables) {
      const res = await pool.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM ${table} WHERE user_id = $1`,
        [userA.id],
      );
      expect(Number(res.rows[0]?.count ?? -1)).toBe(0);
    }

    expect(await countFilesInDir(path.join(tempDir, userA.id))).toBe(0);
  });

  it('PRIV-1: cross-user DELETE /documents/:id returns 404 and leaves document intact', async () => {
    const { userA, userB } = await createTwoUsers(app);
    const pdfBuf = await readFixture('sample-tables.pdf');

    const uploadRes = await userA.agent
      .post('/documents/upload')
      .attach('file', pdfBuf, 'private-doc.pdf');
    expect(uploadRes.status).toBe(202);
    const docId = uploadRes.body.document.id as string;

    const delRes = await userB.agent.delete(`/documents/${docId}`);
    expect(delRes.status).toBe(404);

    const getRes = await userA.agent.get(`/documents/${docId}`);
    expect(getRes.status).toBe(200);
    expect(getRes.body.document.id).toBe(docId);
  });
});
