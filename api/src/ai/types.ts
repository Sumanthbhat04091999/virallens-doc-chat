export interface EmbedDocumentInput {
  title: string;
  text: string;
}

export interface GenerateJsonInput {
  system: string;
  prompt: string;
  /** JSON schema the model must follow (Gemini structured output). */
  schema: Record<string, unknown>;
}

export interface AiProvider {
  /** Identifies the embedding space; vectors from different models are never compared. */
  readonly embeddingModel: string;
  embedDocuments(items: EmbedDocumentInput[]): Promise<number[][]>;
  embedQuery(text: string): Promise<number[]>;
  generateJson(input: GenerateJsonInput): Promise<{ json: unknown; model: string }>;
}

/** The AI provider refused because of a rate limit or quota. */
export class AiRateLimitError extends Error {
  constructor(
    readonly retryAfterSeconds: number,
    /** True when a per-day quota is exhausted: retrying today will not help. */
    readonly daily: boolean,
  ) {
    super(daily ? 'AI daily quota exhausted' : 'AI rate limited');
    this.name = 'AiRateLimitError';
  }
}

/** The AI provider failed or is not configured. */
export class AiUnavailableError extends Error {
  constructor(
    message: string,
    /** True when retrying the same request on the same model would fail the same way (e.g. it was rejected). */
    readonly permanent = false,
  ) {
    super(message);
    this.name = 'AiUnavailableError';
  }
}
