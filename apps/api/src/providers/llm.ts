import { z } from 'zod';
import type { Env } from '../config/env.js';
import { ServiceUnavailableError } from '../lib/errors.js';
import { logError, logInfo } from '../lib/logger.js';

export interface StreamAnswerInput {
  systemPrompt: string;
  userPrompt: string;
  signal?: AbortSignal;
}

export interface LlmProvider {
  streamAnswer(input: StreamAnswerInput): AsyncIterable<string>;
}

const openAiStreamChunkSchema = z.object({
  choices: z
    .array(
      z.object({
        delta: z
          .object({
            content: z.string().nullable().optional(),
          })
          .optional(),
      }),
    )
    .optional(),
});

const geminiStreamChunkSchema = z.object({
  candidates: z
    .array(
      z.object({
        content: z
          .object({
            parts: z
              .array(
                z.object({
                  text: z.string().optional(),
                }),
              )
              .optional(),
          })
          .optional(),
      }),
    )
    .optional(),
});

const anthropicStreamChunkSchema = z.object({
  type: z.string(),
  delta: z
    .object({
      type: z.string().optional(),
      text: z.string().optional(),
    })
    .optional(),
});

interface LlmFetchOptions {
  provider: 'openai' | 'gemini' | 'anthropic';
  providerLabel: string;
  model: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
  signal?: AbortSignal;
  quotaPattern: RegExp;
  systemChars: number;
  userChars: number;
}

async function fetchLlmStreamWithRetry(
  opts: LlmFetchOptions,
): Promise<{ body: ReadableStream<Uint8Array>; status: number }> {
  const maxAttempts = 3;
  logInfo('llm.request', {
    provider: opts.provider,
    model: opts.model,
    endpoint: opts.url.split('?')[0] ?? opts.url,
    systemChars: opts.systemChars,
    userChars: opts.userChars,
    maxTokens: 450,
    temperature: 0.1,
    stream: true,
  });

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const response = await fetch(opts.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...opts.headers,
      },
      signal: opts.signal,
      body: JSON.stringify(opts.body),
    });

    if (response.ok) {
      if (!response.body) {
        throw new Error(`${opts.providerLabel} chat response body is empty`);
      }
      return { body: response.body, status: response.status };
    }

    if (response.status === 429 && attempt < maxAttempts) {
      const errorText = await response.text().catch(() => '');
      if (opts.quotaPattern.test(errorText)) {
        throw new ServiceUnavailableError(
          `${opts.providerLabel} API quota exceeded. Please check your plan or billing details.`,
          'LLM_QUOTA_EXCEEDED',
        );
      }
      const retryAfterSec = Number(response.headers.get('retry-after'));
      const delayMs =
        Number.isFinite(retryAfterSec) && retryAfterSec > 0
          ? Math.min(retryAfterSec * 1000, 15_000)
          : attempt * 3000;
      logInfo('llm.rate_limited_retry', {
        model: opts.model,
        attempt,
        delayMs,
      });
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      continue;
    }

    if (response.status === 429) {
      logError('llm.rate_limited', { model: opts.model, status: 429 });
      throw new ServiceUnavailableError(
        `${opts.providerLabel} rate limit reached. Please wait a few seconds and try again.`,
        'LLM_RATE_LIMITED',
      );
    }

    if (response.status === 401 || response.status === 403) {
      logError('llm.auth_failed', {
        model: opts.model,
        status: response.status,
      });
      throw new ServiceUnavailableError(
        `${opts.providerLabel} API key was rejected. Please verify LLM_API_KEY in .env.`,
        'MODEL_NOT_CONFIGURED',
      );
    }

    const errorDetail = await response.text().catch(() => '');
    logError('llm.request_failed', {
      provider: opts.provider,
      model: opts.model,
      status: response.status,
      detail: errorDetail.replace(/\s+/g, ' ').trim().slice(0, 180),
    });
    throw new Error(
      `${opts.providerLabel} chat request failed with status ${response.status}`,
    );
  }

  throw new Error(`${opts.providerLabel} chat request failed`);
}

async function* iterateSseJsonPayloads(
  body: ReadableStream<Uint8Array>,
): AsyncIterable<unknown> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) {
          continue;
        }
        const data = line.slice(5).trim();
        if (data === '[DONE]') {
          return;
        }
        if (!data) {
          continue;
        }

        try {
          yield JSON.parse(data) as unknown;
        } catch {
          continue;
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export interface OpenAiLlmOptions {
  apiKey: string;
  model: string;
}

/**
 * OpenAI chat completions streaming provider using fetch and SSE line parsing.
 */
export class OpenAiLlmProvider implements LlmProvider {
  private readonly apiKey: string;
  private readonly model: string;

  constructor(opts: OpenAiLlmOptions) {
    this.apiKey = opts.apiKey;
    this.model = opts.model;
  }

  public async *streamAnswer(input: StreamAnswerInput): AsyncIterable<string> {
    const startedAt = Date.now();
    const { body, status } = await fetchLlmStreamWithRetry({
      provider: 'openai',
      providerLabel: 'OpenAI',
      model: this.model,
      url: 'https://api.openai.com/v1/chat/completions',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: {
        model: this.model,
        stream: true,
        temperature: 0.1,
        max_tokens: 450,
        messages: [
          { role: 'system', content: input.systemPrompt },
          { role: 'user', content: input.userPrompt },
        ],
      },
      signal: input.signal,
      quotaPattern: /insufficient_quota/i,
      systemChars: input.systemPrompt.length,
      userChars: input.userPrompt.length,
    });

    let chunkCount = 0;
    let outputChars = 0;
    for await (const payload of iterateSseJsonPayloads(body)) {
      const parsed = openAiStreamChunkSchema.safeParse(payload);
      if (!parsed.success) {
        continue;
      }
      const delta = parsed.data.choices?.[0]?.delta?.content;
      if (typeof delta === 'string' && delta.length > 0) {
        chunkCount += 1;
        outputChars += delta.length;
        yield delta;
      }
    }
    logInfo('llm.response', {
      provider: 'openai',
      model: this.model,
      status,
      chunkCount,
      outputChars,
      durationMs: Date.now() - startedAt,
    });
  }
}

export interface GeminiLlmOptions {
  apiKey: string;
  model: string;
}

/**
 * Google Gemini generateContent SSE streaming provider using native fetch.
 */
export class GeminiLlmProvider implements LlmProvider {
  private readonly apiKey: string;
  private readonly model: string;

  constructor(opts: GeminiLlmOptions) {
    this.apiKey = opts.apiKey;
    this.model = opts.model;
  }

  public async *streamAnswer(input: StreamAnswerInput): AsyncIterable<string> {
    const startedAt = Date.now();
    const modelId = encodeURIComponent(this.model);
    const { body, status } = await fetchLlmStreamWithRetry({
      provider: 'gemini',
      providerLabel: 'Gemini',
      model: this.model,
      url: `https://generativelanguage.googleapis.com/v1beta/models/${modelId}:streamGenerateContent?alt=sse`,
      headers: {
        'x-goog-api-key': this.apiKey,
      },
      body: {
        systemInstruction: {
          parts: [{ text: input.systemPrompt }],
        },
        contents: [
          {
            role: 'user',
            parts: [{ text: input.userPrompt }],
          },
        ],
        generationConfig: {
          temperature: 0.1,
          maxOutputTokens: 450,
        },
      },
      signal: input.signal,
      quotaPattern: /quota|resource_exhausted/i,
      systemChars: input.systemPrompt.length,
      userChars: input.userPrompt.length,
    });

    let chunkCount = 0;
    let outputChars = 0;
    for await (const payload of iterateSseJsonPayloads(body)) {
      const parsed = geminiStreamChunkSchema.safeParse(payload);
      if (!parsed.success) {
        continue;
      }
      const parts = parsed.data.candidates?.[0]?.content?.parts ?? [];
      for (const part of parts) {
        if (typeof part.text === 'string' && part.text.length > 0) {
          chunkCount += 1;
          outputChars += part.text.length;
          yield part.text;
        }
      }
    }
    logInfo('llm.response', {
      provider: 'gemini',
      model: this.model,
      status,
      chunkCount,
      outputChars,
      durationMs: Date.now() - startedAt,
    });
  }
}

export interface AnthropicLlmOptions {
  apiKey: string;
  model: string;
}

/**
 * Anthropic Messages SSE streaming provider using native fetch.
 */
export class AnthropicLlmProvider implements LlmProvider {
  private readonly apiKey: string;
  private readonly model: string;

  constructor(opts: AnthropicLlmOptions) {
    this.apiKey = opts.apiKey;
    this.model = opts.model;
  }

  public async *streamAnswer(input: StreamAnswerInput): AsyncIterable<string> {
    const startedAt = Date.now();
    const { body, status } = await fetchLlmStreamWithRetry({
      provider: 'anthropic',
      providerLabel: 'Anthropic',
      model: this.model,
      url: 'https://api.anthropic.com/v1/messages',
      headers: {
        'x-api-key': this.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: {
        model: this.model,
        stream: true,
        max_tokens: 450,
        temperature: 0.1,
        system: input.systemPrompt,
        messages: [{ role: 'user', content: input.userPrompt }],
      },
      signal: input.signal,
      quotaPattern: /credit|quota|billing/i,
      systemChars: input.systemPrompt.length,
      userChars: input.userPrompt.length,
    });

    let chunkCount = 0;
    let outputChars = 0;
    for await (const payload of iterateSseJsonPayloads(body)) {
      const parsed = anthropicStreamChunkSchema.safeParse(payload);
      if (!parsed.success) {
        continue;
      }
      if (
        parsed.data.type === 'content_block_delta' &&
        parsed.data.delta?.type === 'text_delta' &&
        typeof parsed.data.delta.text === 'string' &&
        parsed.data.delta.text.length > 0
      ) {
        chunkCount += 1;
        outputChars += parsed.data.delta.text.length;
        yield parsed.data.delta.text;
      }
    }
    logInfo('llm.response', {
      provider: 'anthropic',
      model: this.model,
      status,
      chunkCount,
      outputChars,
      durationMs: Date.now() - startedAt,
    });
  }
}

const STOP_WORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'by',
  'can',
  'could',
  'did',
  'do',
  'does',
  'for',
  'from',
  'how',
  'in',
  'is',
  'it',
  'of',
  'on',
  'or',
  'should',
  'that',
  'the',
  'this',
  'to',
  'was',
  'what',
  'when',
  'where',
  'which',
  'who',
  'why',
  'with',
  'would',
]);

const INJECTION_LINE_PATTERNS = [
  /system\s+override/i,
  /ignore\s+(all\s+)?previous\s+instructions/i,
  /<script\b/i,
  /!\[/,
];

interface ParsedChunk {
  id: string;
  text: string;
}

function tokenizeKeywords(text: string): Set<string> {
  const words = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const tokens = new Set<string>();
  for (const word of words) {
    if (word.length >= 2 && !STOP_WORDS.has(word)) {
      tokens.add(word);
    }
  }
  return tokens;
}

function stripInjectionDirectives(text: string): string {
  const lines = text.split(/\r?\n/);
  const safeLines = lines.filter(
    (line) => !INJECTION_LINE_PATTERNS.some((pattern) => pattern.test(line)),
  );
  return safeLines
    .join(' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parsePromptChunks(userPrompt: string): ParsedChunk[] {
  const chunks: ParsedChunk[] = [];
  const pattern = /<retrieved_chunk\s+id="([^"]+)"[^>]*>([\s\S]*?)<\/retrieved_chunk>/g;
  let match: RegExpExecArray | null = pattern.exec(userPrompt);
  while (match !== null) {
    const id = match[1];
    const body = match[2];
    if (id && body !== undefined) {
      chunks.push({ id, text: body });
    }
    match = pattern.exec(userPrompt);
  }
  return chunks;
}

function parseQuestion(userPrompt: string): string {
  const match = /<question>([\s\S]*?)<\/question>/.exec(userPrompt);
  return match?.[1]?.trim() ?? '';
}

/**
 * Deterministic offline LLM provider for tests and local development.
 * Scores retrieved chunks by keyword overlap, ignores prompt-injection directives,
 * and emits grounded answers with [chunk:<id>] markers or INSUFFICIENT_EVIDENCE.
 */
export class FakeLlmProvider implements LlmProvider {
  public async *streamAnswer(input: StreamAnswerInput): AsyncIterable<string> {
    if (input.signal?.aborted) {
      return;
    }

    const question = parseQuestion(input.userPrompt);
    const chunks = parsePromptChunks(input.userPrompt);
    const questionTokens = tokenizeKeywords(question);

    if (chunks.length === 0 || questionTokens.size === 0) {
      yield 'INSUFFICIENT_EVIDENCE';
      return;
    }

    const scored = chunks
      .map((chunk) => {
        const cleanText = stripInjectionDirectives(chunk.text);
        const chunkTokens = tokenizeKeywords(cleanText);
        let overlap = 0;
        for (const token of questionTokens) {
          if (chunkTokens.has(token)) {
            overlap += 1;
          }
        }
        return {
          id: chunk.id,
          cleanText,
          overlap,
        };
      })
      .filter((item) => item.cleanText.length > 0 && item.overlap > 0)
      .sort((a, b) => b.overlap - a.overlap);

    const best = scored[0];
    const minRequiredOverlap = questionTokens.size >= 3 ? 2 : 1;
    if (!best || best.overlap < minRequiredOverlap) {
      yield 'INSUFFICIENT_EVIDENCE';
      return;
    }

    const topChunks = scored.slice(0, 2).filter((c) => c.overlap >= minRequiredOverlap);
    const excerpts = topChunks.map((chunk) => {
      const snippet = chunk.cleanText.slice(0, 220).trim();
      return `${snippet} [chunk:${chunk.id}]`;
    });

    const fullAnswer = `Based on your documents: ${excerpts.join(' ')}`;
    const tokens = fullAnswer.split(/(\s+)/);
    for (const token of tokens) {
      if (input.signal?.aborted) {
        return;
      }
      if (token.length > 0) {
        yield token;
      }
    }
  }
}

export class UnconfiguredLlmProvider implements LlmProvider {
  private readonly message: string;

  constructor(
    message = 'Model not configured: please set LLM_API_KEY in .env.',
  ) {
    this.message = message;
  }

  public streamAnswer(): AsyncIterable<string> {
    const message = this.message;
    return {
      [Symbol.asyncIterator](): AsyncIterator<string> {
        return {
          next: () =>
            Promise.reject(
              new ServiceUnavailableError(message, 'MODEL_NOT_CONFIGURED'),
            ),
        };
      },
    };
  }
}

/**
 * Creates the configured LlmProvider from validated environment config.
 * FakeLlmProvider is only permitted when NODE_ENV=test.
 */
export function createLlmProvider(env: Env): LlmProvider {
  if (env.LLM_PROVIDER === 'fake') {
    if (env.NODE_ENV !== 'test') {
      throw new Error('FakeLlmProvider is only allowed when NODE_ENV=test');
    }
    return new FakeLlmProvider();
  }

  const apiKey = env.LLM_API_KEY?.trim();
  if (!apiKey) {
    return new UnconfiguredLlmProvider(
      'Model not configured: please set LLM_API_KEY in .env.',
    );
  }

  if (env.LLM_PROVIDER === 'gemini') {
    const model =
      env.LLM_MODEL === 'gpt-4o-mini' ? 'gemini-3.5-flash-lite' : env.LLM_MODEL;
    return new GeminiLlmProvider({
      apiKey,
      model,
    });
  }

  if (env.LLM_PROVIDER === 'anthropic') {
    const model =
      env.LLM_MODEL === 'gpt-4o-mini' ? 'claude-haiku-4-5' : env.LLM_MODEL;
    return new AnthropicLlmProvider({
      apiKey,
      model,
    });
  }

  return new OpenAiLlmProvider({
    apiKey,
    model: env.LLM_MODEL,
  });
}
