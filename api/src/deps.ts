import type { AiProvider } from './ai/types.js';
import type { Config } from './config.js';
import type { Db } from './db/db.js';

/** Everything the routes need, injected so tests can swap the database and the AI provider. */
export interface Deps {
  config: Config;
  db: Db;
  ai: AiProvider;
}
