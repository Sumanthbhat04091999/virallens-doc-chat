import { createHash } from 'node:crypto';
import type { AiProvider, GenerateJsonInput } from '../src/ai/types.js';
import { createApp } from '../src/create-app.js';
import type { Config } from '../src/config.js';
import { createPgliteDb, type Db } from '../src/db/db.js';

const DIMENSIONS = 768;

/** Deterministic bag-of-words embedding: texts sharing words get similar vectors. */
export function fakeEmbedding(text: string): number[] {
  const vector = new Array<number>(DIMENSIONS).fill(0);
  for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    const hash = createHash('sha1').update(word).digest();
    vector[hash.readUInt32BE(0) % DIMENSIONS]! += 1;
  }
  const norm = Math.sqrt(vector.reduce((s, v) => s + v * v, 0)) || 1;
  return vector.map((v) => v / norm);
}

export interface FakeAi extends AiProvider {
  /** Set to control the next generateJson result; receives the prompt. */
  answer: (input: GenerateJsonInput) => unknown;
  prompts: string[];
}

/** Parses the <source> blocks of a prompt built by buildPrompt. */
export function sourcesIn(prompt: string): { id: string; document: string; text: string }[] {
  return [...prompt.matchAll(/<source id="(S\d+)" document="([^"]*)"[^>]*>\n([\s\S]*?)\n<\/source>/g)].map((m) => ({
    id: m[1]!,
    document: m[2]!,
    text: m[3]!,
  }));
}

/** Default fake model: answers by quoting the first line of the best matching source. */
export function quoteFirstSource(input: GenerateJsonInput): unknown {
  const question = /<question>\n([\s\S]*?)\n<\/question>/.exec(input.prompt)?.[1] ?? '';
  const words = new Set(question.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []);
  const scored = sourcesIn(input.prompt)
    .map((s) => ({ ...s, score: (s.text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []).filter((w) => words.has(w)).length }))
    .sort((a, b) => b.score - a.score);
  const best = scored[0];
  if (!best || best.score === 0) return { status: 'not_found', answer: '', citations: [] };
  const line = best.text.split('\n')[0]!;
  return { status: 'answered', answer: `${line} [${best.id}]`, citations: [{ source: best.id, quote: line }] };
}

export function createFakeAi(): FakeAi {
  const ai: FakeAi = {
    embeddingModel: 'fake-embedding',
    prompts: [],
    answer: quoteFirstSource,
    async embedDocuments(items) {
      return items.map((item) => fakeEmbedding(`${item.title} ${item.text}`));
    },
    async embedQuery(text) {
      return fakeEmbedding(text);
    },
    async generateJson(input) {
      ai.prompts.push(input.prompt);
      return { json: ai.answer(input), model: 'fake-model' };
    },
  };
  return ai;
}

export const testConfig: Config = {
  databaseUrl: undefined,
  geminiApiKey: 'test',
  chatModel: 'fake-model',
  chatFallbackModel: undefined,
  embeddingModel: 'fake-embedding',
  isProduction: false,
  limits: { questionsPerDay: 50, chunksPerDay: 2000, maxChunksPerDocument: 500, maxChunksPerUser: 1000 },
};

export async function createTestApp(config: Partial<Config> = {}) {
  const db: Db = await createPgliteDb();
  const ai = createFakeAi();
  const app = createApp({ config: { ...testConfig, ...config }, db, ai });
  return { app, db, ai };
}
