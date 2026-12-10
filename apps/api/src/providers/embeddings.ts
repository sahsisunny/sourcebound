import { z } from 'zod';
import type { Env } from '../config/env.js';

export interface EmbeddingProvider {
  readonly dimensions: number;
  embed(texts: string[]): Promise<number[][]>;
}

const openAiEmbeddingsResponseSchema = z.object({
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
 * Deterministic local embedding provider using word and character trigram
 * feature hashing so semantically overlapping texts have high cosine similarity.
 */
export class FakeEmbeddingProvider implements EmbeddingProvider {
  public readonly dimensions: number;

  constructor(dimensions = 1536) {
    if (!Number.isInteger(dimensions) || dimensions <= 0) {
      throw new Error('Embedding dimensions must be a positive integer');
    }
    this.dimensions = dimensions;
  }

  public async embed(texts: string[]): Promise<number[][]> {
    return texts.map((text) => this.embedSingle(text));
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

export interface OpenAiEmbeddingOptions {
  apiKey: string;
  model: string;
  dimensions: number;
}

/**
 * OpenAI embeddings provider using fetch and zod response validation.
 */
export class OpenAiEmbeddingProvider implements EmbeddingProvider {
  public readonly dimensions: number;
  private readonly apiKey: string;
  private readonly model: string;

  constructor(opts: OpenAiEmbeddingOptions) {
    this.apiKey = opts.apiKey;
    this.model = opts.model;
    this.dimensions = opts.dimensions;
  }

  public async embed(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) {
      return [];
    }

    const response = await fetch('https://api.openai.com/v1/embeddings', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: this.model,
        input: texts,
        dimensions: this.dimensions,
      }),
    });

    if (!response.ok) {
      throw new Error(`OpenAI embeddings request failed with status ${response.status}`);
    }

    const rawJson: unknown = await response.json();
    const parsed = openAiEmbeddingsResponseSchema.parse(rawJson);

    if (parsed.data.length !== texts.length) {
      throw new Error(
        `OpenAI embeddings count mismatch: expected ${texts.length}, got ${parsed.data.length}`,
      );
    }

    const sorted = [...parsed.data].sort((a, b) => a.index - b.index);
    return sorted.map((item) => item.embedding);
  }
}

/**
 * Creates the configured EmbeddingProvider from validated environment config.
 */
export function createEmbeddingProvider(env: Env): EmbeddingProvider {
  if (env.EMBEDDING_PROVIDER === 'openai') {
    const apiKey = env.EMBEDDING_API_KEY?.trim();
    if (!apiKey) {
      throw new Error(
        'EMBEDDING_API_KEY is required when EMBEDDING_PROVIDER is "openai"',
      );
    }
    return new OpenAiEmbeddingProvider({
      apiKey,
      model: env.EMBEDDING_MODEL,
      dimensions: env.EMBEDDING_DIMENSIONS,
    });
  }

  return new FakeEmbeddingProvider(env.EMBEDDING_DIMENSIONS);
}
