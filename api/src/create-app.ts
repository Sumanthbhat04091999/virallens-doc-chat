import cookieParser from 'cookie-parser';
import express, { type ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';
import { AiRateLimitError, AiUnavailableError } from './ai/types.js';
import { authRoutes } from './auth/routes.js';
import { chatRoutes } from './chat/routes.js';
import { createMigrator } from './db/migrations.js';
import type { Deps } from './deps.js';
import { documentRoutes } from './documents/routes.js';
import { HttpError } from './http.js';

const errorHandler: ErrorRequestHandler = (error, req, res, _next) => {
  if (error instanceof HttpError) {
    res.status(error.status).json({ error: error.message, ...error.extra });
    return;
  }
  if (error instanceof ZodError) {
    res.status(400).json({ error: error.issues[0]?.message ?? 'Invalid request.' });
    return;
  }
  if (error instanceof AiRateLimitError) {
    res
      .status(429)
      .set('Retry-After', String(error.retryAfterSeconds))
      .json({
        error: error.daily
          ? 'The AI service has used up its free daily quota. Please try again tomorrow.'
          : `The AI service is rate-limited right now (free tier). Try again in ${error.retryAfterSeconds} seconds.`,
        retryAfterSeconds: error.retryAfterSeconds,
        daily: error.daily,
        source: 'ai',
      });
    return;
  }
  if (error instanceof AiUnavailableError) {
    console.error('AI unavailable:', error.message);
    res.status(503).json({ error: 'The AI service is unavailable right now. Please try again in a minute.' });
    return;
  }
  const err = error as { status?: number; type?: string; code?: string; name?: string; message?: string };
  if (err.type === 'entity.too.large') {
    res.status(413).json({ error: 'That request was too large.' });
    return;
  }
  if (err.type === 'entity.parse.failed') {
    res.status(400).json({ error: 'The request body was not valid JSON.' });
    return;
  }
  if (err.code === '23505') {
    res.status(409).json({ error: 'That clashed with another change. Please try again.' });
    return;
  }
  // Log the failure but never request bodies: they can contain document text or questions.
  console.error('Unhandled error', { method: req.method, path: req.path, name: err.name, message: err.message });
  res.status(500).json({ error: 'Something went wrong on our side. Please try again.' });
};

export function createApp(deps: Deps): express.Express {
  const app = express();
  const ensureMigrated = createMigrator(deps.db);

  app.disable('x-powered-by');
  app.set('trust proxy', true);
  app.set('etag', false);

  app.use((_req, res, next) => {
    res.set({
      // Responses are per-user: never let a CDN or browser cache them.
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    });
    next();
  });
  app.use(express.json({ limit: '5mb' }));
  app.use(cookieParser());

  // CSRF defence in depth (with SameSite=Lax cookies): writes must be JSON, which a cross-site
  // form can't send and cross-site scripts can't send without a CORS preflight we never allow.
  app.use((req, _res, next) => {
    if (['POST', 'PUT', 'PATCH'].includes(req.method) && !req.is('application/json')) {
      throw new HttpError(415, 'Requests must be sent as JSON.');
    }
    next();
  });

  app.get('/', (_req, res) => {
    res.json({ service: 'virallens-doc-chat-api', health: '/api/health' });
  });

  app.get('/api/health', async (_req, res) => {
    await ensureMigrated();
    await deps.db.query('SELECT 1');
    res.json({
      ok: true,
      aiConfigured: Boolean(deps.config.geminiApiKey),
      chatModel: deps.config.chatModel,
      embeddingModel: deps.ai.embeddingModel,
    });
  });

  app.use('/api', async (_req, _res, next) => {
    await ensureMigrated();
    next();
  });
  app.use('/api/auth', authRoutes(deps));
  app.use('/api/documents', documentRoutes(deps));
  app.use('/api/chat', chatRoutes(deps));

  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found.' });
  });
  app.use(errorHandler);
  return app;
}
