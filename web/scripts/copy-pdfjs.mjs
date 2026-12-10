// Copies the pdf.js worker, CMaps and standard fonts into public/pdfjs so the browser can load them
// from our own origin. Runs before `next dev` and `next build`; the output is not committed.
import { cpSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = dirname(require.resolve('pdfjs-dist/package.json'));
const target = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'pdfjs');

mkdirSync(target, { recursive: true });
cpSync(join(root, 'build', 'pdf.worker.min.mjs'), join(target, 'pdf.worker.min.mjs'));
cpSync(join(root, 'cmaps'), join(target, 'cmaps'), { recursive: true });
cpSync(join(root, 'standard_fonts'), join(target, 'standard_fonts'), { recursive: true });
console.log('pdf.js assets copied to public/pdfjs');
