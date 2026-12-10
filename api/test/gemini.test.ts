import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGeminiProvider } from '../src/ai/gemini.js';
import { AiRateLimitError } from '../src/ai/types.js';
import type { Config } from '../src/config.js';

const config = (chatFallbackModel: string | undefined): Config => ({
  databaseUrl: undefined,
  geminiApiKey: 'test-key',
  chatModel: 'main-model',
  chatFallbackModel,
  embeddingModel: 'gemini-embedding-2',
  isProduction: false,
  limits: { questionsPerDay: 1, chunksPerDay: 1, maxChunksPerDocument: 1, maxChunksPerUser: 1 },
});

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const answer = () => reply(200, { candidates: [{ content: { parts: [{ text: '{"status":"answered"}' }] } }] });
const rateLimited = (retryDelay: string) =>
  reply(429, {
    error: { message: 'quota', details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay }] },
  });
const input = { system: 'system', prompt: 'prompt', schema: {} };
const modelsCalled = (fetch: ReturnType<typeof vi.fn>) =>
  fetch.mock.calls.map(([url]) => /models\/([^:]+):/.exec(String(url))?.[1]);

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('chat model fallback', () => {
  it('switches to the fallback model at once when the main model is rate limited', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(rateLimited('5s')).mockResolvedValueOnce(answer());
    vi.stubGlobal('fetch', fetch);
    const started = Date.now();
    const result = await createGeminiProvider(config('fallback-model')).generateJson(input);
    expect(result).toEqual({ json: { status: 'answered' }, model: 'fallback-model' });
    expect(modelsCalled(fetch)).toEqual(['main-model', 'fallback-model']);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('switches at once when the main model is overloaded', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(reply(503, { error: { message: 'overloaded' } }))
      .mockResolvedValueOnce(answer());
    vi.stubGlobal('fetch', fetch);
    const result = await createGeminiProvider(config('fallback-model')).generateJson(input);
    expect(result.model).toBe('fallback-model');
    expect(modelsCalled(fetch)).toEqual(['main-model', 'fallback-model']);
  });

  it('waits out a short rate limit on the last model left', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn().mockResolvedValueOnce(rateLimited('2s')).mockResolvedValueOnce(answer());
    vi.stubGlobal('fetch', fetch);
    const pending = createGeminiProvider(config(undefined)).generateJson(input);
    await vi.runAllTimersAsync();
    expect((await pending).model).toBe('main-model');
    expect(modelsCalled(fetch)).toEqual(['main-model', 'main-model']);
  });

  it('reports the rate limit when every model is limited for the day', async () => {
    const daily = () =>
      reply(429, {
        error: {
          message: 'quota',
          details: [
            {
              '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
              violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }],
            },
          ],
        },
      });
    const fetch = vi.fn().mockResolvedValueOnce(daily()).mockResolvedValueOnce(daily());
    vi.stubGlobal('fetch', fetch);
    const error = await createGeminiProvider(config('fallback-model')).generateJson(input).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AiRateLimitError);
    expect((error as AiRateLimitError).daily).toBe(true);
    expect(modelsCalled(fetch)).toEqual(['main-model', 'fallback-model']);
  });
});
