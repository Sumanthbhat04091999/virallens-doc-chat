// Local server: `npm run dev` / `npm start`. Reads api/.env if it exists.
import { existsSync } from 'node:fs';

if (existsSync('.env')) process.loadEnvFile('.env');

const { createApp } = await import('./create-app.js');
const { createDefaultDeps } = await import('./bootstrap.js');

const deps = createDefaultDeps();
const port = Number(process.env.PORT || 4000);

createApp(deps).listen(port, () => {
  console.log(`API listening on http://localhost:${port}`);
  console.log(deps.config.databaseUrl ? 'Database: DATABASE_URL' : 'Database: embedded PGlite in api/.data');
  if (!deps.config.geminiApiKey) console.warn('GEMINI_API_KEY is not set: uploads and chat will fail.');
});
