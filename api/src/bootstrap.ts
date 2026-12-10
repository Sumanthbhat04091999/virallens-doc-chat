import path from 'node:path';
import { createGeminiProvider } from './ai/gemini.js';
import { loadConfig } from './config.js';
import { createPgDb, createPgliteDb, lazyDb, type Db } from './db/db.js';
import type { Deps } from './deps.js';

/**
 * Production: Postgres from DATABASE_URL (set by the Neon integration) and Gemini.
 * Local runs without DATABASE_URL use an embedded Postgres (PGlite) stored in api/.data.
 */
export function createDefaultDeps(): Deps {
  const config = loadConfig();
  let db: Db;
  if (config.databaseUrl) {
    db = createPgDb(config.databaseUrl);
  } else if (!config.isProduction) {
    const dataDir = path.resolve(process.env.PGLITE_DIR || '.data/pglite');
    db = lazyDb(() => createPgliteDb(dataDir));
  } else {
    db = lazyDb(() => Promise.reject(new Error('DATABASE_URL is not set. Connect the Neon integration.')));
  }
  return { config, db, ai: createGeminiProvider(config) };
}
