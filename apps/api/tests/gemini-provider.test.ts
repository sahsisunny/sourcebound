import { afterEach, describe, expect, it, vi } from 'vitest';
import { getEnv } from '../src/config/env.js';
import { ServiceUnavailableError } from '../src/lib/errors.js';
import {
  createLlmProvider,
  GeminiLlmProvider,
  UnconfiguredLlmProvider,
} from '../src/providers/llm.js';

function createSseStream(events: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const evt of events) {
        controller.enqueue(encoder.encode(evt));
      }
      controller.close();
    },
  });
}

describe('GeminiLlmProvider', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('creates GeminiLlmProvider from env with gemini-3.5-flash-lite default and returns UnconfiguredLlmProvider when key is missing', () => {
    const baseEnv = getEnv();

    const missingKey = createLlmProvider({
      ...baseEnv,
      NODE_ENV: 'development',
      LLM_PROVIDER: 'gemini',
      LLM_API_KEY: '',
    });
    expect(missingKey).toBeInstanceOf(UnconfiguredLlmProvider);

    const configured = createLlmProvider({
      ...baseEnv,
      NODE_ENV: 'development',
      LLM_PROVIDER: 'gemini',
      LLM_API_KEY: 'test-gemini-key',
      LLM_MODEL: 'gpt-4o-mini',
    });
    expect(configured).toBeInstanceOf(GeminiLlmProvider);
  });

  it('streams text chunks from Gemini SSE endpoint with x-goog-api-key header', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        createSseStream([
          'data: {"candidates":[{"content":{"parts":[{"text":"Hello "}]}}]}\n\n',
          'data: {"candidates":[{"content":{"parts":[{"text":"world [chunk:abc]."}]}}]}\n\n',
          'data: [DONE]\n\n',
        ]),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      ),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const provider = new GeminiLlmProvider({
      apiKey: 'gem-key-123',
      model: 'gemini-3.5-flash-lite',
    });

    const tokens: string[] = [];
    for await (const token of provider.streamAnswer({
      systemPrompt: 'Answer only from chunks.',
      userPrompt: 'What is the policy?',
    })) {
      tokens.push(token);
    }

    expect(tokens.join('')).toBe('Hello world [chunk:abc].');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:streamGenerateContent?alt=sse',
    );
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe(
      'gem-key-123',
    );
    const body = JSON.parse(String(init.body)) as {
      systemInstruction: { parts: { text: string }[] };
      contents: { role: string; parts: { text: string }[] }[];
    };
    expect(body.systemInstruction.parts[0]?.text).toBe(
      'Answer only from chunks.',
    );
    expect(body.contents[0]?.parts[0]?.text).toBe('What is the policy?');
  });

  it('maps 401/403 to MODEL_NOT_CONFIGURED and quota 429 to LLM_QUOTA_EXCEEDED', async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('Unauthorized', { status: 401 }))
      .mockResolvedValueOnce(
        new Response('RESOURCE_EXHAUSTED: quota exceeded', { status: 429 }),
      ) as unknown as typeof fetch;

    const provider = new GeminiLlmProvider({
      apiKey: 'bad-key',
      model: 'gemini-3.5-flash-lite',
    });

    await expect(async () => {
      for await (const _ of provider.streamAnswer({
        systemPrompt: 's',
        userPrompt: 'u',
      })) {
        // noop
      }
    }).rejects.toMatchObject({
      name: 'ServiceUnavailableError',
      code: 'MODEL_NOT_CONFIGURED',
    } satisfies Partial<ServiceUnavailableError>);

    await expect(async () => {
      for await (const _ of provider.streamAnswer({
        systemPrompt: 's',
        userPrompt: 'u',
      })) {
        // noop
      }
    }).rejects.toMatchObject({
      name: 'ServiceUnavailableError',
      code: 'LLM_QUOTA_EXCEEDED',
    } satisfies Partial<ServiceUnavailableError>);
  });
});

