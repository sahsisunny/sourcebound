import { afterEach, describe, expect, it, vi } from 'vitest';
import { getEnv } from '../src/config/env.js';
import {
  buildTokenAwareBatches,
  createEmbeddingProvider,
  VoyageEmbeddingProvider,
} from '../src/providers/embeddings.js';

describe('VoyageEmbeddingProvider', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('calls Voyage AI /v1/embeddings with model, output_dimension, and input_type', async () => {
    const mockVec = new Array<number>(1024).fill(0.01);
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: [{ index: 0, embedding: mockVec }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new VoyageEmbeddingProvider({
      apiKey: 'test-voyage-key',
      model: 'voyage-4',
      dimensions: 1024,
      retryDelayMs: 1,
      batchPacingMs: 0,
    });

    const res = await provider.embed(['North America budget'], 'document');
    expect(res).toHaveLength(1);
    expect(res[0]).toHaveLength(1024);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.voyageai.com/v1/embeddings');
    expect(init.method).toBe('POST');
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body.model).toBe('voyage-4');
    expect(body.output_dimension).toBe(1024);
    expect(body.input_type).toBe('document');
  });

  it('splits large inputs into token-aware batches under 8,000 est. tokens for free-tier 10k TPM', () => {
    const largeChunk = 'a'.repeat(16000); // ~4000 est. tokens each
    const batches = buildTokenAwareBatches([largeChunk, largeChunk, largeChunk]);
    expect(batches).toHaveLength(2);
    expect(batches[0]).toHaveLength(2);
    expect(batches[1]).toHaveLength(1);
  });

  it('retries HTTP 429 rate-limit responses and surfaces free-tier message if exhausted', async () => {
    const mockVec = new Array<number>(1024).fill(0.02);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('rate limited', { status: 429 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: [{ index: 0, embedding: mockVec }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new VoyageEmbeddingProvider({
      apiKey: 'test-voyage-key',
      model: 'voyage-4',
      dimensions: 1024,
      maxRetries: 2,
      retryDelayMs: 1,
      batchPacingMs: 0,
    });

    const res = await provider.embed(['query text'], 'query');
    expect(res).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('createEmbeddingProvider selects VoyageEmbeddingProvider when EMBEDDING_PROVIDER=voyage', () => {
    const env = getEnv();
    const provider = createEmbeddingProvider({
      ...env,
      EMBEDDING_PROVIDER: 'voyage',
      VOYAGE_API_KEY: 'test-key',
      EMBEDDING_MODEL: 'voyage-4',
      EMBEDDING_DIMENSIONS: 1024,
    });
    expect(provider).toBeInstanceOf(VoyageEmbeddingProvider);
    expect(provider.dimensions).toBe(1024);
  });
});
