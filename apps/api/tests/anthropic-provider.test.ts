import { afterEach, describe, expect, it, vi } from 'vitest';
import { getEnv } from '../src/config/env.js';
import { ServiceUnavailableError } from '../src/lib/errors.js';
import {
  AnthropicLlmProvider,
  createLlmProvider,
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

describe('AnthropicLlmProvider', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('creates AnthropicLlmProvider from env and returns UnconfiguredLlmProvider when key is missing', () => {
    const baseEnv = getEnv();

    const missingKey = createLlmProvider({
      ...baseEnv,
      NODE_ENV: 'development',
      LLM_PROVIDER: 'anthropic',
      LLM_API_KEY: '',
    });
    expect(missingKey).toBeInstanceOf(UnconfiguredLlmProvider);

    const configured = createLlmProvider({
      ...baseEnv,
      NODE_ENV: 'development',
      LLM_PROVIDER: 'anthropic',
      LLM_API_KEY: 'sk-ant-test',
      LLM_MODEL: 'gpt-4o-mini',
    });
    expect(configured).toBeInstanceOf(AnthropicLlmProvider);
  });

  it('streams text_delta chunks from Anthropic Messages SSE endpoint', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        createSseStream([
          'event: message_start\ndata: {"type":"message_start"}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Net 30 "}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"terms [chunk:abc]."}}\n\n',
          'event: message_stop\ndata: {"type":"message_stop"}\n\n',
        ]),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      ),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const provider = new AnthropicLlmProvider({
      apiKey: 'sk-ant-123',
      model: 'claude-haiku-4-5',
    });

    const tokens: string[] = [];
    for await (const token of provider.streamAnswer({
      systemPrompt: 'Answer only from chunks.',
      userPrompt: 'What are the payment terms?',
    })) {
      tokens.push(token);
    }

    expect(tokens.join('')).toBe('Net 30 terms [chunk:abc].');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    const headers = init.headers as Record<string, string>;
    expect(headers['x-api-key']).toBe('sk-ant-123');
    expect(headers['anthropic-version']).toBe('2023-06-01');

    const body = JSON.parse(String(init.body)) as {
      model: string;
      system: string;
      messages: { role: string; content: string }[];
    };
    expect(body.model).toBe('claude-haiku-4-5');
    expect(body.system).toBe('Answer only from chunks.');
    expect(body.messages[0]?.content).toBe('What are the payment terms?');
  });

  it('maps 401/403 to MODEL_NOT_CONFIGURED and billing 429 to LLM_QUOTA_EXCEEDED', async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('Unauthorized', { status: 401 }))
      .mockResolvedValueOnce(
        new Response('credit balance too low', { status: 429 }),
      ) as unknown as typeof fetch;

    const provider = new AnthropicLlmProvider({
      apiKey: 'bad-key',
      model: 'claude-haiku-4-5',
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

