import { EMBEDDING_DIMENSIONS, type Config } from '../config.js';
import {
  AiRateLimitError,
  AiUnavailableError,
  type AiProvider,
  type EmbedDocumentInput,
  type GenerateJsonInput,
} from './types.js';

const BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
/** batchEmbedContents accepts at most 100 inputs per call. */
const EMBED_BATCH = 100;

/** Rounds of chat attempts (each tries every model once) and the time after which no new attempt starts. */
const CHAT_ROUNDS = 4;
const CHAT_DEADLINE_MS = 45_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface GenerateResponse {
  candidates?: Array<{
    finishReason?: string;
    content?: { parts?: Array<{ text?: string; thought?: boolean }> };
  }>;
  promptFeedback?: { blockReason?: string };
}

/** Reads the JSON answer from a generateContent response, skipping any thought parts. */
function answerJson(result: GenerateResponse): unknown {
  const candidate = result.candidates?.[0];
  const text = (candidate?.content?.parts ?? [])
    .filter((part) => !part.thought && typeof part.text === 'string')
    .map((part) => part.text)
    .join('');
  if (!text) {
    // Blocked or cut off: the same prompt would fail the same way on this model.
    const reason = candidate?.finishReason ?? result.promptFeedback?.blockReason ?? 'unknown';
    throw new AiUnavailableError(`The AI returned no answer (${reason}).`, true);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new AiUnavailableError('The AI returned malformed output.');
  }
}

interface GeminiErrorPayload {
  error?: {
    message?: string;
    details?: Array<{
      '@type'?: string;
      retryDelay?: string;
      violations?: Array<{ quotaId?: string; quotaMetric?: string }>;
    }>;
  };
}

function toRateLimitError(payload: GeminiErrorPayload | undefined): AiRateLimitError {
  let retryAfterSeconds = 30;
  let daily = false;
  for (const detail of payload?.error?.details ?? []) {
    const type = detail['@type'] ?? '';
    if (type.endsWith('RetryInfo') && detail.retryDelay) {
      const seconds = Number.parseFloat(detail.retryDelay);
      if (Number.isFinite(seconds)) retryAfterSeconds = Math.max(1, Math.ceil(seconds));
    }
    if (type.endsWith('QuotaFailure')) {
      for (const violation of detail.violations ?? []) {
        if (/per ?day/i.test(`${violation.quotaId ?? ''} ${violation.quotaMetric ?? ''}`)) daily = true;
      }
    }
  }
  return new AiRateLimitError(retryAfterSeconds, daily);
}

/** L2-normalises a vector (required for gemini-embedding-001 at reduced sizes; harmless otherwise). */
function normalize(values: number[]): number[] {
  const norm = Math.sqrt(values.reduce((sum, v) => sum + v * v, 0)) || 1;
  return values.map((v) => v / norm);
}

export function createGeminiProvider(config: Config): AiProvider {
  const embeddingModel = config.embeddingModel;
  // gemini-embedding-2 rejects task_type; it takes the task as a text prefix instead.
  const usesTextPrefixes = embeddingModel.startsWith('gemini-embedding-2');

  /**
   * Sends one Gemini request. With `patient`, overloads and short per-minute rate limits are retried here;
   * without it the first failure goes straight back, so the caller can switch to another model instead of waiting.
   */
  async function post<T>(path: string, body: unknown, timeoutMs: number, patient = true): Promise<T> {
    const key = config.geminiApiKey;
    if (!key) throw new AiUnavailableError('The AI service is not configured (GEMINI_API_KEY is missing).');
    const attempts = patient ? 3 : 1;
    // Only the model, method and outcome are logged: request bodies hold document text and questions.
    const call = path.replace(/^models\//, '');
    let lastError = 'unknown error';
    for (let attempt = 1; attempt <= attempts; attempt++) {
      if (attempt > 1) await sleep(800 * 2 ** (attempt - 1));
      const started = Date.now();
      const fail = (reason: string) => {
        lastError = `${call}: ${reason}`.slice(0, 300);
        console.warn(`Gemini ${lastError} (attempt ${attempt} of ${attempts}, ${Date.now() - started} ms)`);
      };
      let response: Response;
      try {
        response = await fetch(`${BASE_URL}/${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (response.ok) return (await response.json()) as T;
      } catch (error) {
        const timedOut = error instanceof Error && error.name === 'TimeoutError';
        fail(timedOut ? `no response within ${timeoutMs} ms` : error instanceof Error ? error.message : String(error));
        continue;
      }

      const payload = (await response.json().catch(() => undefined)) as GeminiErrorPayload | undefined;
      if (response.status === 429) {
        const limit = toRateLimitError(payload);
        fail(limit.daily ? 'daily quota used up' : `rate limited, retry in ${limit.retryAfterSeconds} s`);
        // Short per-minute waits are absorbed here; long or daily limits go back to the caller.
        if (!limit.daily && limit.retryAfterSeconds <= 6 && attempt < attempts) {
          await sleep(limit.retryAfterSeconds * 1000);
          continue;
        }
        throw limit;
      }
      fail(`HTTP ${response.status}: ${payload?.error?.message ?? response.statusText}`);
      if (response.status >= 500) continue; // overloaded or transient: retry
      throw new AiUnavailableError(`AI request failed (${lastError})`, true);
    }
    throw new AiUnavailableError(`AI service unavailable (${lastError})`);
  }

  return {
    embeddingModel,

    async embedDocuments(items: EmbedDocumentInput[]): Promise<number[][]> {
      const vectors: number[][] = [];
      for (let start = 0; start < items.length; start += EMBED_BATCH) {
        const batch = items.slice(start, start + EMBED_BATCH);
        const result = await post<{ embeddings?: Array<{ values?: number[] }> }>(
          `models/${embeddingModel}:batchEmbedContents`,
          {
            requests: batch.map((item) => ({
              model: `models/${embeddingModel}`,
              content: {
                parts: [{ text: usesTextPrefixes ? `title: ${item.title || 'none'} | text: ${item.text}` : item.text }],
              },
              ...(usesTextPrefixes ? {} : { taskType: 'RETRIEVAL_DOCUMENT', title: item.title }),
              outputDimensionality: EMBEDDING_DIMENSIONS,
            })),
          },
          60_000,
        );
        const embeddings = result.embeddings ?? [];
        if (embeddings.length !== batch.length) throw new AiUnavailableError('Unexpected embedding response.');
        for (const embedding of embeddings) {
          if (embedding.values?.length !== EMBEDDING_DIMENSIONS) {
            throw new AiUnavailableError('Unexpected embedding size.');
          }
          vectors.push(normalize(embedding.values));
        }
      }
      return vectors;
    },

    async embedQuery(text: string): Promise<number[]> {
      const result = await post<{ embedding?: { values?: number[] } }>(
        `models/${embeddingModel}:embedContent`,
        {
          model: `models/${embeddingModel}`,
          content: { parts: [{ text: usesTextPrefixes ? `task: search result | query: ${text}` : text }] },
          ...(usesTextPrefixes ? {} : { taskType: 'RETRIEVAL_QUERY' }),
          outputDimensionality: EMBEDDING_DIMENSIONS,
        },
        // One short query normally takes well under a second; a stuck call is retried rather than waited on.
        10_000,
      );
      const values = result.embedding?.values;
      if (values?.length !== EMBEDDING_DIMENSIONS) throw new AiUnavailableError('Unexpected embedding size.');
      return normalize(values);
    },

    async generateJson({ system, prompt, schema }: GenerateJsonInput) {
      const models = [...new Set([config.chatModel, config.chatFallbackModel])].filter((m): m is string => Boolean(m));
      const request = {
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: 'application/json', responseJsonSchema: schema, maxOutputTokens: 8192 },
      };
      // Free-tier models are sometimes overloaded ("high demand") for a few seconds, and a try a moment later
      // usually works. So each round tries every model once without waiting on any of them, and the rounds are
      // spaced 1.5, 3 and 4.5 s apart. A model is dropped only when its daily quota is used up or it rejects the
      // request.
      const deadline = Date.now() + CHAT_DEADLINE_MS;
      const lastErrors = new Map<string, AiRateLimitError | AiUnavailableError>();
      const dropped = new Set<string>();
      for (let round = 0; round < CHAT_ROUNDS; round++) {
        if (round > 0) await sleep(1500 * round);
        for (const model of models) {
          if (dropped.has(model) || Date.now() >= deadline) continue;
          try {
            // Answers normally take 2-5 s, so a model that hasn't answered in 20 s is treated as stuck.
            const result = await post<GenerateResponse>(`models/${model}:generateContent`, request, 20_000, false);
            return { json: answerJson(result), model };
          } catch (error) {
            if (!(error instanceof AiRateLimitError || error instanceof AiUnavailableError)) throw error;
            lastErrors.set(model, error);
            if (error instanceof AiRateLimitError ? error.daily : error.permanent) dropped.add(model);
          }
        }
        if (dropped.size === models.length) break;
      }
      // Report a rate limit only when it is what stopped every model; otherwise the service is just busy.
      const errors = [...lastErrors.values()];
      const limits = errors.filter((e): e is AiRateLimitError => e instanceof AiRateLimitError);
      if (limits.length > 0 && limits.length === errors.length) throw limits.find((e) => !e.daily) ?? limits[0];
      throw errors.find((e) => e instanceof AiUnavailableError) ?? new AiUnavailableError('No chat model is configured.');
    },
  };
}
