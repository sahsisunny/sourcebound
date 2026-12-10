import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Express } from 'express';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

describe('Slice 4: Document Versioning', () => {
  let pool: pg.Pool;
  let app: Express;
  let tempDir: string;
  let fileStore: LocalFileStore;
  const embeddingProvider = new FakeEmbeddingProvider(1536);

  beforeAll(async () => {
    pool = await getTestPool();
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sb-slice4-'));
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

  it('VER-1: same-name upload returns 409 DUPLICATE_NAME; mode=replace creates v2; mode=keep_both creates second doc', async () => {
    const { userA } = await createTwoUsers(app);
    const v1Buf = await readFixture('sample-tables.pdf');
    const v2Buf = await readFixture('sample-tables-v2.pdf');

    const firstRes = await userA.agent
      .post('/documents/upload')
      .attach('file', v1Buf, 'policy.pdf');
    expect(firstRes.status).toBe(202);
    const doc1Id = firstRes.body.document.id as string;
    expect(firstRes.body.document.latestVersionNumber).toBe(1);
    expect(firstRes.body.document.activeVersionNumber).toBeNull();
    expect(firstRes.body.document.isUpdating).toBe(false);

    await drainIngestionQueue(pool, fileStore, embeddingProvider);

    const dupRes = await userA.agent
      .post('/documents/upload')
      .attach('file', v2Buf, 'policy.pdf');
    expect(dupRes.status).toBe(409);
    expect(dupRes.body).toEqual({
      error: 'A document with this name already exists.',
      code: 'DUPLICATE_NAME',
      existingDocumentId: doc1Id,
      displayName: 'policy.pdf',
    });

    const replaceRes = await userA.agent
      .post('/documents/upload')
      .field('mode', 'replace')
      .attach('file', v2Buf, 'policy.pdf');
    expect(replaceRes.status).toBe(202);
    expect(replaceRes.body.document.id).toBe(doc1Id);
    expect(replaceRes.body.document.activeVersionNumber).toBe(1);
    expect(replaceRes.body.document.latestVersionNumber).toBe(2);
    expect(replaceRes.body.document.status).toBe('ready');
    expect(replaceRes.body.document.latestStatus).toBe('processing');
    expect(replaceRes.body.document.isUpdating).toBe(true);

    const keepBothRes = await userA.agent
      .post('/documents/upload')
      .field('mode', 'keep_both')
      .attach('file', v2Buf, 'policy.pdf');
    expect(keepBothRes.status).toBe(202);
    expect(keepBothRes.body.document.id).not.toBe(doc1Id);
    expect(keepBothRes.body.document.displayName).toBe('policy.pdf');
    expect(keepBothRes.body.document.latestVersionNumber).toBe(1);
  });

  it('VER-3, VER-5, VER-6: replacing v1 with v2 supersedes v1, deletes v1 chunks & file, and marks old citations superseded', async () => {
    const { userA } = await createTwoUsers(app);
    const v1Buf = await readFixture('sample-tables.pdf');
    const v2Buf = await readFixture('sample-tables-v2.pdf');

    const uploadV1 = await userA.agent
      .post('/documents/upload')
      .attach('file', v1Buf, 'handbook.pdf');
    expect(uploadV1.status).toBe(202);
    const docId = uploadV1.body.document.id as string;

    await drainIngestionQueue(pool, fileStore, embeddingProvider);

    const v1VersionRow = await pool.query<{ id: string; file_reference: string }>(
      `SELECT id, file_reference
       FROM document_versions
       WHERE document_id = $1 AND user_id = $2 AND version_number = 1`,
      [docId, userA.id],
    );
    const v1Id = v1VersionRow.rows[0]!.id;
    const v1FileRef = v1VersionRow.rows[0]!.file_reference;
    await expect(fileStore.readPdf(v1FileRef)).resolves.toBeInstanceOf(Buffer);

    // Ask about IronVault on v1 -> answers & cites v1
    const chatV1 = await userA.agent
      .post('/chat')
      .send({ question: 'IronVault' });
    expect(chatV1.status).toBe(200);
    const doneV1 = parseSseEvents(chatV1.text).find((e) => e.event === 'done')
      ?.data as SseDonePayload;
    expect(doneV1.answer).not.toBe(REFUSAL_MESSAGE);
    expect(doneV1.answer).toContain('Based on your documents:');
    expect(doneV1.citations.length).toBeGreaterThan(0);
    expect(doneV1.citations[0]?.versionNumber).toBe(1);
    expect(doneV1.citations[0]?.superseded).toBe(false);
    const conversationId = doneV1.conversationId;

    // Upload v2 via POST /documents/:id/versions
    const uploadV2 = await userA.agent
      .post(`/documents/${docId}/versions`)
      .attach('file', v2Buf, 'handbook-v2.pdf');
    expect(uploadV2.status).toBe(202);
    expect(uploadV2.body.document.id).toBe(docId);
    expect(uploadV2.body.document.activeVersionNumber).toBe(1);
    expect(uploadV2.body.document.latestVersionNumber).toBe(2);
    expect(uploadV2.body.document.isUpdating).toBe(true);

    await drainIngestionQueue(pool, fileStore, embeddingProvider);

    const docAfterV2 = await userA.agent.get(`/documents/${docId}`);
    expect(docAfterV2.status).toBe(200);
    expect(docAfterV2.body.document.activeVersionNumber).toBe(2);
    expect(docAfterV2.body.document.latestVersionNumber).toBe(2);
    expect(docAfterV2.body.document.status).toBe('ready');
    expect(docAfterV2.body.document.isUpdating).toBe(false);

    // VER-3: IronVault is no longer in v2 -> refusal message
    const chatIronVaultAfter = await userA.agent
      .post('/chat')
      .send({ question: 'IronVault' });
    expect(chatIronVaultAfter.status).toBe(200);
    const doneIronVaultAfter = parseSseEvents(chatIronVaultAfter.text).find(
      (e) => e.event === 'done',
    )?.data as SseDonePayload;
    expect(doneIronVaultAfter.answer).toBe(REFUSAL_MESSAGE);
    expect(doneIronVaultAfter.citations).toEqual([]);

    // VER-3: $80 domestic per diem in v2 -> answers & cites v2
    const chatPerDiem = await userA.agent
      .post('/chat')
      .send({ question: 'What is the domestic per diem $80 rate?' });
    expect(chatPerDiem.status).toBe(200);
    const donePerDiem = parseSseEvents(chatPerDiem.text).find(
      (e) => e.event === 'done',
    )?.data as SseDonePayload;
    expect(donePerDiem.answer).toContain('$80');
    expect(donePerDiem.citations.length).toBeGreaterThan(0);
    expect(donePerDiem.citations[0]?.versionNumber).toBe(2);
    expect(donePerDiem.citations[0]?.superseded).toBe(false);

    // VER-5: DB has 0 chunks for v1 and v1 file is deleted from disk
    const v1Chunks = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM chunks
       WHERE user_id = $1 AND version_id = $2`,
      [userA.id, v1Id],
    );
    expect(Number(v1Chunks.rows[0]?.count ?? '-1')).toBe(0);
    await expect(fileStore.readPdf(v1FileRef)).rejects.toThrow();

    // VER-6: old conversation message citing v1 now has superseded: true
    const convRes = await userA.agent.get(`/conversations/${conversationId}`);
    expect(convRes.status).toBe(200);
    const messages = convRes.body.conversation.messages as Array<{
      role: string;
      citations: Array<{ versionNumber: number; superseded: boolean }>;
    }>;
    const oldAssistantMsg = messages.find((m) => m.role === 'assistant');
    expect(oldAssistantMsg).toBeDefined();
    expect(oldAssistantMsg!.citations.length).toBeGreaterThan(0);
    expect(oldAssistantMsg!.citations[0]?.versionNumber).toBe(1);
    expect(oldAssistantMsg!.citations[0]?.superseded).toBe(true);
  });

  it('VER-4: failed v2 keeps v1 active and still answers IronVault', async () => {
    const { userA } = await createTwoUsers(app);
    const v1Buf = await readFixture('sample-tables.pdf');
    const corruptBuf = await readFixture('corrupt.pdf');

    const uploadV1 = await userA.agent
      .post('/documents/upload')
      .attach('file', v1Buf, 'resilient.pdf');
    expect(uploadV1.status).toBe(202);
    const docId = uploadV1.body.document.id as string;

    await drainIngestionQueue(pool, fileStore, embeddingProvider);

    const uploadV2 = await userA.agent
      .post(`/documents/${docId}/versions`)
      .attach('file', corruptBuf, 'corrupt.pdf');
    expect(uploadV2.status).toBe(202);

    await drainIngestionQueue(pool, fileStore, embeddingProvider);

    const docRes = await userA.agent.get(`/documents/${docId}`);
    expect(docRes.status).toBe(200);
    expect(docRes.body.document.status).toBe('ready');
    expect(docRes.body.document.latestStatus).toBe('failed');
    expect(docRes.body.document.activeVersionNumber).toBe(1);
    expect(docRes.body.document.latestVersionNumber).toBe(2);
    expect(docRes.body.document.isUpdating).toBe(false);
    expect(
      String(docRes.body.document.failureReason).toLowerCase(),
    ).toContain('corrupt');

    const chatRes = await userA.agent
      .post('/chat')
      .send({ question: 'IronVault' });
    expect(chatRes.status).toBe(200);
    const done = parseSseEvents(chatRes.text).find((e) => e.event === 'done')
      ?.data as SseDonePayload;
    expect(done.answer).not.toBe(REFUSAL_MESSAGE);
    expect(done.answer).toContain('Based on your documents:');
    expect(done.citations.length).toBeGreaterThan(0);
    expect(done.citations[0]?.versionNumber).toBe(1);
  });

  it('PRIV-1: returns 404 when uploading a new version to another user document', async () => {
    const { userA, userB } = await createTwoUsers(app);
    const v1Buf = await readFixture('sample-tables.pdf');
    const v2Buf = await readFixture('sample-tables-v2.pdf');

    const uploadRes = await userA.agent
      .post('/documents/upload')
      .attach('file', v1Buf, 'private.pdf');
    expect(uploadRes.status).toBe(202);
    const docId = uploadRes.body.document.id as string;

    const foreignRes = await userB.agent
      .post(`/documents/${docId}/versions`)
      .attach('file', v2Buf, 'evil.pdf');
    expect(foreignRes.status).toBe(404);
  });
});
