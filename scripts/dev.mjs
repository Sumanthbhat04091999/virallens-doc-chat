// One command for local development: starts the API (port 4000) and the web app (port 3000).
// Without DATABASE_URL the API uses an embedded Postgres (PGlite) in api/.data, so the only thing
// you need is GEMINI_API_KEY in api/.env (see api/.env.example).
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

for (const app of ['api', 'web']) {
  if (!existsSync(join(root, app, 'node_modules'))) {
    console.error(`Dependencies are missing in ${app}/. Run "npm run setup" first.`);
    process.exit(1);
  }
}
if (!existsSync(join(root, 'api', '.env'))) {
  console.warn('api/.env not found: copy api/.env.example to api/.env and add your GEMINI_API_KEY.');
}

const children = ['api', 'web'].map((app) => {
  const child = spawn('npm', ['run', 'dev'], { cwd: join(root, app), shell: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const prefix = app === 'api' ? '\x1b[36m[api]\x1b[0m ' : '\x1b[35m[web]\x1b[0m ';
  const forward = (stream, target) =>
    stream.on('data', (data) => {
      for (const line of data.toString().split(/\r?\n/)) if (line) target.write(prefix + line + '\n');
    });
  forward(child.stdout, process.stdout);
  forward(child.stderr, process.stderr);
  child.on('exit', (code) => {
    console.log(`${prefix}exited with code ${code}`);
    stop();
  });
  return child;
});

let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    if (child.exitCode !== null) continue;
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F']);
    else child.kill('SIGTERM');
  }
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
console.log('Starting the API on http://localhost:4000 and the web app on http://localhost:3000 ...');
