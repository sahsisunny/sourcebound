import { z } from 'zod';
import type { Env } from '../config/env.js';
import { ServiceUnavailableError } from '../lib/errors.js';
import { logInfo } from '../lib/logger.js';

export type EmbeddingInputType = 'document' | 'query';

export type BatchProgressCallback = (
  completedBatches: number,
  totalBatches: number,
) => Promise<void> | void;

export interface EmbeddingProvider {
  readonly dimensions: number;
  embed(
    texts: string[],
    inputType?: EmbeddingInputType,
    onBatchProgress?: BatchProgressCallback,
  ): Promise<number[][]>;
}

const voyageEmbeddingsResponseSchema = z.object({
  data: z.array(
    z.object({
      index: z.number().int().nonnegative(),
      embedding: z.array(z.number()),
    }),
  ),
});

function fnv1a32(input: string, seed = 0x811c9dc5): number {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

/**
 * Deterministic local embedding provider for offline unit and isolation tests.
 */
export class FakeEmbeddingProvider implements EmbeddingProvider {
  public readonly dimensions: number;

  constructor(dimensions = 1024) {
    if (!Number.isInteger(dimensions) || dimensions <= 0) {
      throw new Error('Embedding dimensions must be a positive integer');
    }
    this.dimensions = dimensions;
  }

  public async embed(
    texts: string[],
    _inputType?: EmbeddingInputType,
    onBatchProgress?: BatchProgressCallback,
  ): Promise<number[][]> {
    const out = texts.map((text) => this.embedSingle(text));
    await onBatchProgress?.(1, 1);
    return out;
  }

  private embedSingle(text: string): number[] {
    const vec = new Array<number>(this.dimensions).fill(0);
    const normalized = text.toLowerCase().replace(/\s+/g, ' ').trim();
    const words = normalized.match(/[a-z0-9]+/g) ?? [];

    for (const word of words) {
      this.addFeature(vec, `w:${word}`, 2.0);
      if (word.length >= 3) {
        for (let i = 0; i <= word.length - 3; i += 1) {
          this.addFeature(vec, `t:${word.slice(i, i + 3)}`, 1.0);
        }
      }
    }

    let normSq = 0;
    for (let i = 0; i < this.dimensions; i += 1) {
      const val = vec[i] ?? 0;
      normSq += val * val;
    }

    if (normSq === 0) {
      vec[0] = 1;
      return vec;
    }

    const norm = Math.sqrt(normSq);
    for (let i = 0; i < this.dimensions; i += 1) {
      vec[i] = (vec[i] ?? 0) / norm;
    }
    return vec;
  }

  private addFeature(vec: number[], token: string, weight: number): void {
    const idxHash = fnv1a32(token, 0x811c9dc5);
    const signHash = fnv1a32(token, 0x9e3779b9);
    const idx = idxHash % this.dimensions;
    const sign = (signHash & 1) === 0 ? 1 : -1;
    vec[idx] = (vec[idx] ?? 0) + sign * weight;
  }
}

export interface VoyageEmbeddingOptions {
  apiKey: string;
  model: string;
  dimensions: number;
  maxTokensPerBatch?: number;
  maxItemsPerBatch?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  batchPacingMs?: number;
}

// Voyage AI free-tier limits (no payment method on file): 3 RPM and 10,000 TPM.
const DEFAULT_MAX_TOKENS_PER_BATCH = 8000;
const DEFAULT_MAX_ITEMS_PER_BATCH = 16;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_RETRY_DELAY_MS = 21000;
const DEFAULT_BATCH_PACING_MS = 21000;

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function buildTokenAwareBatches(
  texts: string[],
  maxTokensPerBatch = DEFAULT_MAX_TOKENS_PER_BATCH,
  maxItemsPerBatch = DEFAULT_MAX_ITEMS_PER_BATCH,
): string[][] {
  const batches: string[][] = [];
  let current: string[] = [];
  let currentTokens = 0;

  for (const text of texts) {
    const tokens = estimateTokens(text);
    const wouldExceedTokens =
      current.length > 0 && currentTokens + tokens > maxTokensPerBatch;
    const wouldExceedItems = current.length >= maxItemsPerBatch;

    if (wouldExceedTokens || wouldExceedItems) {
      batches.push(current);
      current = [];
      currentTokens = 0;
    }

    current.push(text);
    currentTokens += tokens;
  }

  if (current.length > 0) {
    batches.push(current);
  }

  return batches;
}

/**
 * Voyage AI embeddings provider (voyage-4) with token-aware batching and 429
 * retry/pacing for Voyage free-tier limits (3 RPM, 10,000 TPM).
 */
export class VoyageEmbeddingProvider implements EmbeddingProvider {
  public readonly dimensions: number;
  private readonly apiKey: string;
  private readonly model: string;
  private readonly maxTokensPerBatch: number;
  private readonly maxItemsPerBatch: number;
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;
  private readonly batchPacingMs: number;

  constructor(opts: VoyageEmbeddingOptions) {
    this.apiKey = opts.apiKey;
    this.model = opts.model;
    this.dimensions = opts.dimensions;
    this.maxTokensPerBatch =
      opts.maxTokensPerBatch ?? DEFAULT_MAX_TOKENS_PER_BATCH;
    this.maxItemsPerBatch =
      opts.maxItemsPerBatch ?? DEFAULT_MAX_ITEMS_PER_BATCH;
    this.maxRetries = opts.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.retryDelayMs = opts.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
    this.batchPacingMs = opts.batchPacingMs ?? DEFAULT_BATCH_PACING_MS;
  }

  public async embed(
    texts: string[],
    inputType?: EmbeddingInputType,
    onBatchProgress?: BatchProgressCallback,
  ): Promise<number[][]> {
    if (texts.length === 0) {
      return [];
    }

    const batches = buildTokenAwareBatches(
      texts,
      this.maxTokensPerBatch,
      this.maxItemsPerBatch,
    );
    const results: number[][] = [];

    for (let i = 0; i < batches.length; i += 1) {
      const batch = batches[i];
      if (!batch) {
        continue;
      }
      if (i > 0 && this.batchPacingMs > 0) {
        await sleep(this.batchPacingMs);
      }

      const vectors = await this.embedBatchWithRetry(batch, inputType);
      for (const vec of vectors) {
        results.push(vec);
      }
      await onBatchProgress?.(i + 1, batches.length);
    }

    return results;
  }

  private async embedBatchWithRetry(
    batch: string[],
    inputType?: EmbeddingInputType,
  ): Promise<number[][]> {
    const startedAt = Date.now();
    const inputChars = batch.reduce((sum, text) => sum + text.length, 0);
    logInfo('embedding.request', {
      provider: 'voyage',
      model: this.model,
      endpoint: 'https://api.voyageai.com/v1/embeddings',
      inputType: inputType ?? 'document',
      batchSize: batch.length,
      inputChars,
      dimensions: this.dimensions,
    });

    for (let attempt = 1; attempt <= this.maxRetries; attempt += 1) {
      const response = await fetch('https://api.voyageai.com/v1/embeddings', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.model,
          input: batch,
          output_dimension: this.dimensions,
          ...(inputType ? { input_type: inputType } : {}),
        }),
      });

      if (response.status === 429) {
        if (attempt === this.maxRetries) {
          throw new Error(
            'Voyage AI rate limit reached (free tier: 3 RPM / 10,000 TPM). Please wait a minute and retry.',
          );
        }
        const retryAfterSec = Number(response.headers.get('retry-after'));
        const delayMs =
          Number.isFinite(retryAfterSec) && retryAfterSec > 0
            ? retryAfterSec * 1000
            : this.retryDelayMs;
        await sleep(delayMs);
        continue;
      }

      if (!response.ok) {
        throw new Error(
          `Voyage embeddings request failed with status ${response.status}`,
        );
      }

      const rawJson: unknown = await response.json();
      const parsed = voyageEmbeddingsResponseSchema.parse(rawJson);

      if (parsed.data.length !== batch.length) {
        throw new Error(
          `Voyage embeddings count mismatch: expected ${batch.length}, got ${parsed.data.length}`,
        );
      }

      const sorted = [...parsed.data].sort((a, b) => a.index - b.index);
      logInfo('embedding.response', {
        provider: 'voyage',
        model: this.model,
        status: response.status,
        vectorCount: sorted.length,
        dimensions: this.dimensions,
        durationMs: Date.now() - startedAt,
      });
      return sorted.map((item) => item.embedding);
    }

    throw new Error('Voyage embeddings request failed after retries');
  }
}

export class UnconfiguredEmbeddingProvider implements EmbeddingProvider {
  public readonly dimensions: number;
  private readonly message: string;

  constructor(
    dimensions = 1024,
    message = 'Embedding model not configured: please set VOYAGE_API_KEY in .env.',
  ) {
    this.dimensions = dimensions;
    this.message = message;
  }

  public async embed(): Promise<number[][]> {
    throw new ServiceUnavailableError(this.message, 'MODEL_NOT_CONFIGURED');
  }
}

/**
 * Creates the configured EmbeddingProvider from validated environment config.
 * Only Voyage AI is supported for real embeddings; 'fake' is only allowed when NODE_ENV=test.
 */
export function createEmbeddingProvider(env: Env): EmbeddingProvider {
  if (env.EMBEDDING_PROVIDER === 'fake') {
    if (env.NODE_ENV !== 'test') {
      throw new Error(
        'FakeEmbeddingProvider is only allowed when NODE_ENV=test',
      );
    }
    return new FakeEmbeddingProvider(env.EMBEDDING_DIMENSIONS);
  }

  const apiKey = env.VOYAGE_API_KEY?.trim();
  if (!apiKey) {
    return new UnconfiguredEmbeddingProvider(
      env.EMBEDDING_DIMENSIONS,
      'Embedding model not configured: please set VOYAGE_API_KEY in .env.',
    );
  }

  return new VoyageEmbeddingProvider({
    apiKey,
    model: env.EMBEDDING_MODEL,
    dimensions: env.EMBEDDING_DIMENSIONS,
  });
}
