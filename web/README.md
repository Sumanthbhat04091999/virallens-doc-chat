# web

The Next.js app for Sourced. The [root README](../README.md) explains what it does and how to run everything.

- `npm run dev` here starts only the web app, on http://localhost:3000. It proxies `/api/*` to `API_URL` (default
  `http://localhost:4000`), so start the API too, or run `npm run dev` at the repo root to start both.
- `predev` and `prebuild` copy pdf.js's worker, character maps and standard fonts into `public/pdfjs/`
  (git-ignored), so the browser loads them from this site and the CSP can stay `'self'`.
- `npm run lint`, `npm test` and `npm run build` are the checks; `npm run check` at the root runs them with the
  API's.
