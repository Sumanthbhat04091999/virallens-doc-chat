// `npm run migrate`: applies pending migrations to DATABASE_URL (or the local embedded database).
import { existsSync } from 'node:fs';

if (existsSync('.env')) process.loadEnvFile('.env');

const { createDefaultDeps } = await import('../bootstrap.js');
const { migrate } = await import('./migrations.js');

const { db } = createDefaultDeps();
try {
  const applied = await migrate(db);
  console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'Database is up to date.');
} finally {
  await db.close();
}
