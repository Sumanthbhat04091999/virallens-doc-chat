/**
 * All runtime configuration comes from environment variables.
 * Only GEMINI_API_KEY is a secret; DATABASE_URL is injected by the Neon integration on Vercel.
 */
export interface Limits {
  /** Questions a user can ask per UTC day (protects the shared free-tier Gemini quota). */
  questionsPerDay: number;
  /** Passages a user can embed per UTC day. */
  chunksPerDay: number;
  /** Passages allowed in one document version (roughly 1,000 pages of dense text). */
  maxChunksPerDocument: number;
  /** Passages a user can keep in total. */
  maxChunksPerUser: number;
}

export interface Config {
  databaseUrl: string | undefined;
  geminiApiKey: string | undefined;
  chatModel: string;
  chatFallbackModel: string | undefined;
  embeddingModel: string;
  isProduction: boolean;
  limits: Limits;
}

function positiveInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
}

export function loadConfig(): Config {
  return {
    databaseUrl: process.env.DATABASE_URL || process.env.POSTGRES_URL || undefined,
    geminiApiKey: process.env.GEMINI_API_KEY || undefined,
    // Free tier: gemini-3.5-flash-lite allows 15 requests a minute and 500 a day; gemini-3.8-flash only 5 and 20.
    chatModel: process.env.GEMINI_CHAT_MODEL || 'gemini-3.5-flash-lite',
    // Optional second model, tried when the main one fails. Off by default: in the live test the obvious
    // candidate, gemini-3.1-flash-lite, answered "high demand" for minutes on end, which only added delay.
    chatFallbackModel:
      process.env.GEMINI_CHAT_FALLBACK_MODEL && process.env.GEMINI_CHAT_FALLBACK_MODEL !== 'none'
        ? process.env.GEMINI_CHAT_FALLBACK_MODEL
        : undefined,
    embeddingModel: process.env.GEMINI_EMBEDDING_MODEL || 'gemini-embedding-2',
    isProduction: process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL),
    limits: {
      questionsPerDay: positiveInt('LIMIT_QUESTIONS_PER_DAY', 100),
      chunksPerDay: positiveInt('LIMIT_CHUNKS_PER_DAY', 5000),
      maxChunksPerDocument: positiveInt('LIMIT_CHUNKS_PER_DOCUMENT', 3000),
      maxChunksPerUser: positiveInt('LIMIT_CHUNKS_PER_USER', 10000),
    },
  };
}

/** Embedding size stored in Postgres (vector(768)). Changing it needs a migration. */
export const EMBEDDING_DIMENSIONS = 768;
