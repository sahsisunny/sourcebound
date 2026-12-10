import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Express } from 'express';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { GREETING_REPLY, isGreeting } from '../src/chat/chatService.js';
import { FakeEmbeddingProvider } from '../src/providers/embeddings.js';
import { FakeLlmProvider } from '../src/providers/llm.js';
import { LocalFileStore } from '../src/storage/localStore.js';
import { createTwoUsers, getTestPool } from './helpers/isolation.js';

describe('Chat greetings and scope helpers', () => {
  let pool: pg.Pool;
  let app: Express;
  let tempDir: string;

  beforeAll(async () => {
    pool = await getTestPool();
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sb-greet-'));
    app = createApp({
      pool,
      checkDb: async () => true,
      enableRateLimit: false,
      fileStore: new LocalFileStore(tempDir),
      embeddingProvider: new FakeEmbeddingProvider(),
      llmProvider: new FakeLlmProvider(),
    });
  });

  afterAll(async () => {
    await pool.end();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('detects standalone greetings and ignores real questions', () => {
    expect(isGreeting('hi')).toBe(true);
    expect(isGreeting('Hello!')).toBe(true);
    expect(isGreeting('Good morning')).toBe(true);
    expect(isGreeting('Hey there!')).toBe(true);
    expect(isGreeting('What is the Q3 revenue?')).toBe(false);
    expect(isGreeting('Hi, what is the Q3 revenue?')).toBe(false);
  });

  it('responds to greetings via POST /chat with a friendly message and no citations', async () => {
    const { userA } = await createTwoUsers(app);

    const res = await userA.agent
      .post('/chat')
      .send({ question: 'Hello!' })
      .expect(200);

    expect(res.text).toContain(GREETING_REPLY);
    expect(res.text).toContain('"citations":[]');
  });
});

