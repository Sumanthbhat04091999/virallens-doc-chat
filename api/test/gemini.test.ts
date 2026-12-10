import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGeminiProvider } from '../src/ai/gemini.js';
import { AiRateLimitError, AiUnavailableError } from '../src/ai/types.js';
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
const input = { system: 'SYSTEM-RULES', prompt: 'QUESTION-AND-DOCUMENT-TEXT', schema: {} };
const modelsCalled = (fetch: ReturnType<typeof vi.fn>) =>
  fetch.mock.calls.map(([url]) => /models\/([^:]+):/.exec(String(url))?.[1]);

let warnings: string[] = [];
beforeEach(() => {
  warnings = [];
  vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => void warnings.push(args.join(' ')));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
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
    // The failure is logged with the model, but never with the prompt.
    expect(warnings).toEqual([expect.stringContaining('main-model:generateContent: rate limited')]);
    expect(warnings.join(' ')).not.toMatch(/QUESTION-AND-DOCUMENT-TEXT|SYSTEM-RULES/);
  });

  it('switches at once when the main model does not answer in time', async () => {
    const timeout = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
    const fetch = vi.fn().mockRejectedValueOnce(timeout).mockResolvedValueOnce(answer());
    vi.stubGlobal('fetch', fetch);
    const result = await createGeminiProvider(config('fallback-model')).generateJson(input);
    expect(result.model).toBe('fallback-model');
    expect(warnings).toEqual([expect.stringContaining('main-model:generateContent: no response within 20000 ms')]);
  });

  it('goes back to the main model after a pause when both models are overloaded', async () => {
    vi.useFakeTimers();
    const overloaded = () => reply(503, { error: { message: 'high demand' } });
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(overloaded())
      .mockResolvedValueOnce(overloaded())
      .mockResolvedValueOnce(answer());
    vi.stubGlobal('fetch', fetch);
    const pending = createGeminiProvider(config('fallback-model')).generateJson(input);
    await vi.runAllTimersAsync();
    expect((await pending).model).toBe('main-model');
    expect(modelsCalled(fetch)).toEqual(['main-model', 'fallback-model', 'main-model']);
  });

  it('gives up after four rounds and reports the service as unavailable', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn().mockImplementation(async () => reply(503, { error: { message: 'high demand' } }));
    vi.stubGlobal('fetch', fetch);
    const pending = createGeminiProvider(config('fallback-model'))
      .generateJson(input)
      .catch((e: unknown) => e);
    await vi.runAllTimersAsync();
    expect(await pending).toBeInstanceOf(AiUnavailableError);
    expect(fetch).toHaveBeenCalledTimes(8);
  });

  it('tries a model once per round even if it is also named as the fallback', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn().mockImplementation(async () => reply(503, { error: { message: 'high demand' } }));
    vi.stubGlobal('fetch', fetch);
    const pending = createGeminiProvider(config('main-model'))
      .generateJson(input)
      .catch((e: unknown) => e);
    await vi.runAllTimersAsync();
    expect(await pending).toBeInstanceOf(AiUnavailableError);
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it('stops trying a model that rejects the request', async () => {
    vi.useFakeTimers();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(reply(400, { error: { message: 'bad field' } }))
      .mockResolvedValueOnce(reply(503, { error: { message: 'high demand' } }))
      .mockResolvedValueOnce(answer());
    vi.stubGlobal('fetch', fetch);
    const pending = createGeminiProvider(config('fallback-model')).generateJson(input);
    await vi.runAllTimersAsync();
    expect((await pending).model).toBe('fallback-model');
    expect(modelsCalled(fetch)).toEqual(['main-model', 'fallback-model', 'fallback-model']);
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

  it('tries the only model again after a pause when it is rate limited', async () => {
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
