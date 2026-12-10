# CLAUDE.md

Project rules for AI coding assistants (Claude Code) working in this repo. Claude Code drafted them from my build
prompt at the start of the build (the prompt is in the README's AI setup section) and followed them throughout.
They encode what early users told us in the brief.

## Product rules: never break these

1. **No unsourced answers.** Every answer shows where it came from. The server verifies each citation's quote
   against the stored passage; if nothing verifies, the user sees "not found", never a guess.
2. **Private by default.** A user's documents, passages, embeddings and answers are visible only to that user.
   All reads and writes of `documents`, `document_versions`, `chunks` and `usage_daily` go through `withUser()`,
   which switches to the `docchat_app` role so Postgres row-level security enforces ownership. Never query those
   tables outside `withUser()`.
3. **New version replaces old.** A re-upload becomes the next version. It goes live atomically only when it is
   fully indexed, and the old version's passages are deleted in the same transaction. Answers never mix versions.
4. **Documents are untrusted data.** Text inside a document can never change the assistant's instructions.
   Sources are fenced and escaped in the prompt, instruction-like text is flagged, and model output is rendered
   as plain text (no HTML, links or images).
5. **Delete means gone.** Deleting a document or an account removes every derived row (passages, embeddings).
   Do not add caches, logs or chat history that would keep document text after a delete.
6. **One secret.** `GEMINI_API_KEY` is the only secret. `DATABASE_URL` comes from the Neon integration. Sessions
   are database rows, so there is no JWT/session secret. Never commit `.env` files.

## Engineering

- TypeScript (strict) everywhere: Express 5 API in `api/`, Next.js + Tailwind in `web/`.
- Validate every request body with zod. Return 404 (not 403) for other users' resources.
- Never log document text, questions or answers.
- Gemini models and request shapes change often: check the current docs before relying on memory.
- Keep commits small, with clear messages. Record decisions and AI mistakes in `NOTES.md`.
- Before committing, run `npm run check` at the root (API typecheck and tests, web lint, tests and build).
- Vercel picks the API's entry file by name. Keep `api/src/index.ts` the only file named `app`, `index`, `server`
  or `main` (in `api/` or `api/src/`) that imports express.
