# Build notes

A running log of decisions and of the places where the AI assistant (Claude Code) was wrong, written while
building. Newest entries are at the bottom of each section.

## Decisions

### Text is extracted in the browser; the server never receives the file
Vercel Functions reject request bodies over 4.5 MB, but uploads must work up to 20 MB. The options were
(a) chunked binary uploads stored in Postgres, (b) a blob store, or (c) extracting text in the browser and
sending only text. I chose (c). The text of a 20 MB PDF is usually a few hundred KB, sent in small page
batches. It also means the original file never leaves the user's machine and there is no stored file to
delete later. Trade-off: the server trusts the client's text, which is fine because users only ever query
their own documents.

### Login works across two vercel.app domains through a same-origin proxy
`vercel.app` is on the Public Suffix List, so the web app and the API are different *sites*. A cookie set
by the API domain would be a third-party cookie, which Safari and Firefox block. The web app instead
rewrites `/api/*` to the API (Next.js `rewrites`). From the browser's side everything is same-origin, the
session cookie is first-party (`HttpOnly; Secure; SameSite=Lax`), and the API needs no CORS at all.
Because Vercel's CDN can cache external rewrites when the upstream allows it, every API response sends
`Cache-Control: no-store`.

### Database sessions, so the Gemini key is the only secret
Session tokens are 32 random bytes in an HttpOnly cookie; only their SHA-256 is stored in `sessions`.
There is no JWT signing secret to manage or leak, and logout or account deletion revokes a session at once.
Passwords use scrypt from Node's standard library (no native modules to break on Vercel).

### Privacy is enforced by Postgres row-level security, not only by WHERE clauses
Every query on documents, versions, passages or usage runs through `withUser()`, which switches to a
restricted `docchat_app` role and sets `app.user_id` inside the transaction. RLS policies then hide other
users' rows even if a query forgets its `user_id` filter. Tests check this directly: one user cannot read,
delete or insert another user's rows, and the restricted role cannot read `users` or `sessions` at all.

### A new version replaces the old one atomically
A re-upload creates version N+1 in `uploading` state. Only when every page is indexed does one transaction
delete the old version (and through cascades its passages and embeddings) and mark the new one `ready`. A
partial unique index allows at most one `ready` version per document, so the database itself prevents
answers mixing versions. If the new upload fails, the old version stays live.

### Answers are verified before they are shown, so they are not streamed
The model must return structured JSON: an answer with `[S#]` markers plus an exact quote for every cited
source. The server checks each quote against the stored passage (verbatim, or near-verbatim with the words
in order). Citations that fail are dropped; if none survive, the user gets "not found" with the closest
passages instead of an unsupported answer. A streamed answer cannot be taken back once it is on screen, so
answers arrive whole, after verification.

### Hybrid retrieval with exact vector search
Vector similarity alone misses exact terms such as product codes, names and table figures, so each question
also runs Postgres full-text search, and the two rankings are merged with reciprocal rank fusion. The
vector search is exact (no ANN index): one user's library is small, and a filtered approximate index can
silently miss the right passage. If libraries grow large, add HNSW with pgvector iterative scans.

### Tables keep their headers
The browser extractor rebuilds PDF table rows from text positions and emits them as `| a | b | c |` rows.
The chunker never splits a row, and when a table runs into a new passage it repeats the header row, so a
number like "$49" keeps the column name ("Price") that gives it meaning.

### Models
Chat: `gemini-3.8-flash` (stable, free tier), falling back to `gemini-3.5-flash-lite` when rate-limited.
Embeddings: `gemini-embedding-2` at 768 dimensions. Each version records the embedding model it was indexed
with, and retrieval only compares vectors from the same model. There is never a fallback embedding model,
because vectors from different models are not comparable.

### Free-tier honesty
On the Gemini API free tier, Google may use submitted content to improve its products. That conflicts with
"my documents are private", so the app says so on screen and in the README. A real launch needs the paid
tier, where content is not used.

## Where the AI was wrong

1. **Outdated Gemini model names and request shapes.** The first plan, written from the assistant's
   training memory, used `gemini-2.5-flash` for chat and `taskType: RETRIEVAL_DOCUMENT` for embeddings.
   Checking the current docs before writing the client showed that `gemini-2.5-flash` is deprecated (calls
   are re-routed to `gemini-3.5-flash-lite`), and that `gemini-embedding-2` rejects `task_type` and takes the
   task as a text prefix (`title: … | text: …` and `task: search result | query: …`). Caught by reading the
   docs first. The client now uses prefixes for `gemini-embedding-2` and `taskType` only for older models.
2. **Wrong import path for the pgvector extension in PGlite.** The assistant imported
   `@electric-sql/pglite/vector`, which no longer exists. In PGlite 0.6 the extension moved to its own
   package (`@electric-sql/pglite-pgvector`). Caught by the first test run failing to resolve the module.
3. **A "forgiving" quote check that let wrong facts through.** This is the one that matters most. The
   assistant's first citation verifier accepted a quote if 85% of its words appeared in the passage in
   order, to tolerate small formatting differences. A unit test written to check altered facts failed:
   the quote "Employees may work remotely up to **three** days per week" verified against a passage saying
   "**two** days", because 9 of 10 words matched. The fuzzy fallback was the exact hole the feature exists
   to close. It now compares every letter and digit and ignores only case, spacing, punctuation and table
   pipes, so formatting can differ but words can't. I also added a check that flags numbers in an answer
   that appear in none of its cited passages.
