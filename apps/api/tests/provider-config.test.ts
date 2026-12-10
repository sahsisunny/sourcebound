import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Express } from 'express';
import type pg from 'pg';
import { createApp } from '../src/app.js';
import { buildGroundedPrompts } from '../src/chat/chatService.js';
import { getEnv } from '../src/config/env.js';
import {
  createEmbeddingProvider,
  FakeEmbeddingProvider,
  UnconfiguredEmbeddingProvider,
} from '../src/providers/embeddings.js';
import {
  createLlmProvider,
  UnconfiguredLlmProvider,
} from '../src/providers/llm.js';
import { LocalFileStore } from '../src/storage/localStore.js';
import { createTwoUsers, getTestPool } from './helpers/isolation.js';

describe('Provider configuration and prompt synthesis rules', () => {
  let pool: pg.Pool;
  let app: Express;
  let tempDir: string;

  beforeAll(async () => {
    pool = await getTestPool();
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sb-prov-'));
    app = createApp({
      pool,
      checkDb: async () => true,
      enableRateLimit: false,
      fileStore: new LocalFileStore(tempDir),
      embeddingProvider: new FakeEmbeddingProvider(),
      llmProvider: new UnconfiguredLlmProvider(),
    });
  });

  afterAll(async () => {
    await pool.end();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('rejects fake providers when NODE_ENV is not test', () => {
    const env = getEnv();
    expect(() =>
      createLlmProvider({ ...env, NODE_ENV: 'production', LLM_PROVIDER: 'fake' }),
    ).toThrow(/only allowed when NODE_ENV=test/i);
    expect(() =>
      createEmbeddingProvider({
        ...env,
        NODE_ENV: 'development',
        EMBEDDING_PROVIDER: 'fake',
      }),
    ).toThrow(/only allowed when NODE_ENV=test/i);
  });

  it('returns UnconfiguredLlmProvider and UnconfiguredEmbeddingProvider when API keys are missing', () => {
    const env = getEnv();
    const llm = createLlmProvider({
      ...env,
      NODE_ENV: 'development',
      LLM_PROVIDER: 'openai',
      LLM_API_KEY: '',
    });
    const emb = createEmbeddingProvider({
      ...env,
      NODE_ENV: 'development',
      EMBEDDING_PROVIDER: 'voyage',
      VOYAGE_API_KEY: '',
    });
    expect(llm).toBeInstanceOf(UnconfiguredLlmProvider);
    expect(emb).toBeInstanceOf(UnconfiguredEmbeddingProvider);
  });

  it('POST /chat returns 503 with clear "Model not configured" error when LLM key is missing', async () => {
    const { userA } = await createTwoUsers(app);
    // Seed a dummy chunk so retrieval passes and hits the LLM provider
    const docRes = await userA.agent
      .post('/documents/upload')
      .attach('file', Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n'), 'test.pdf');
    expect(docRes.status).toBe(202);
    const docId = docRes.body.document.id as string;
    const versionId = docRes.body.document.latestVersionId as string;

    const { insertChunksAndMarkReady } = await import(
      '../src/db/repos/documentsRepo.js'
    );
    const [vec] = await new FakeEmbeddingProvider().embed(['budget report']);
    await insertChunksAndMarkReady(pool, userA.id, {
      documentId: docId,
      versionId,
      pageCount: 1,
      chunks: [
        {
          pageStart: 1,
          pageEnd: 1,
          kind: 'text',
          text: 'North America budget report is $18,400,000.',
          embedding: vec ?? [],
        },
      ],
    });

    const chatRes = await userA.agent
      .post('/chat')
      .send({ question: 'What is the budget report?' });

    expect(chatRes.status).toBe(503);
    expect(chatRes.body.code).toBe('MODEL_NOT_CONFIGURED');
    expect(String(chatRes.body.error)).toMatch(/model not configured/i);
  });

  it('instructs the LLM to synthesize a concise answer and never paste raw chunk text', () => {
    const { systemPrompt } = buildGroundedPrompts('What is the budget?', []);
    expect(systemPrompt).toMatch(/synthesized answer/i);
    expect(systemPrompt).toMatch(/never copy or paste raw chunk text/i);
  });
});
