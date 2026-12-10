import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';

describe('GET /health', () => {
  it('returns 200 ok when database is connected', async () => {
    const app = createApp({
      checkDb: async () => true,
    });

    const res = await request(app).get('/health');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', db: 'connected' });
  });

  it('returns 503 degraded when database is disconnected', async () => {
    const app = createApp({
      checkDb: async () => false,
    });

    const res = await request(app).get('/health');

    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: 'degraded', db: 'disconnected' });
  });

  it('returns 503 degraded when checkDb rejects', async () => {
    const app = createApp({
      checkDb: async () => {
        throw new Error('connection refused');
      },
    });

    const res = await request(app).get('/health');

    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: 'degraded', db: 'disconnected' });
  });
});
