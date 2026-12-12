# Build notes

A running log of decisions and of the places where the AI assistant (Claude Code) was wrong. Claude Code wrote
these entries while it built the app. Newest entries are at the bottom of each section.

## Decisions

### Text is extracted in the browser; the server never receives the file
Vercel Functions reject request bodies over 4.5 MB, but uploads must work up to 20 MB. The options were
(a) chunked binary uploads stored in Postgres, (b) a blob store, or (c) extracting text in the browser and
sending only text. The choice was (c). The text of a 20 MB PDF is usually a few hundred KB, sent in small page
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
source. The server checks each quote against the stored passage: every letter and digit must match, and only
case, spacing, punctuation and table pipes are ignored (see AI mistake 3). Citations that fail are dropped;
if none survive, the user gets "not found" with the closest passages instead of an unsupported answer. A streamed answer cannot be taken back once it is on screen, so
answers arrive whole, after verification.

### Hybrid retrieval with exact vector search
Vector similarity alone misses exact terms such as product codes, names and table figures, so each question
also runs Postgres full-text search, and the two rankings are merged with reciprocal rank fusion. The
vector search is exact (no ANN index): one user's library is small, and a filtered approximate index can
silently miss the right passage. If libraries grow large, add HNSW with pgvector iterative scans.

### Tables keep their headers
The browser extractor rebuilds PDF table rows from text positions and emits them as `| a | b | c |` rows.
The chunker never splits a row, and when a table runs into a new passage it repeats the header row, so a
number like "$49" keeps the column name ("Price") that gives it meaning. A gap wider than 1.2 em always
starts a new cell. Inside a table, a narrower gap (over half an em) also does when most rows have text
starting at that same x, because that is a column's left edge (see mistake 7).

### Models
Chat: `gemini-3.5-flash-lite`, which the free tier allows 15 requests a minute and 500 a day.
(`gemini-3.8-flash` allows 5 and 20: see mistake 6.) In the live test, answers took about 2 seconds. Free-tier
models are sometimes overloaded for a few seconds ("high demand", HTTP 503), and a try a moment later usually
works. So the API tries up to four times, 1.5, 3 and 4.5 s apart, instead of failing the question.
A second model can be set with `GEMINI_CHAT_FALLBACK_MODEL`. Each round then tries both, and a model whose
daily quota is used up is skipped. It is off by default. The obvious candidate, `gemini-3.1-flash-lite`, has
its own 500-a-day quota, but in the live test it answered "high demand" to every request for about eight
minutes, so trying it first only added delay.
Embeddings: `gemini-embedding-2` at 768 dimensions. The free tier counts every passage in a batch as one
request: 100 a minute, 1,000 a day and 30,000 tokens a minute, shared by every user of the app. So indexing a
long document takes a few minutes (the upload waits out each limit and says so), and the app can index about
1,000 passages a day in total. Each version records the embedding model it was indexed
with, and retrieval only compares vectors from the same model. There is never a fallback embedding model,
because vectors from different models are not comparable.

### Free-tier honesty
On the Gemini API free tier, Google may use submitted content to improve its products. That conflicts with
"my documents are private", so the app says so on screen and in the README. A real launch needs the paid
tier, where content is not used.

### Chat history stays in the browser tab
Answers are kept in memory on the page and never stored. "Delete means gone" then holds with no extra
work: when a document is deleted, answers that quoted it are removed from the screen too, and answers that
quoted a replaced version are marked as outdated. The trade-off is that reloading the page clears the chat.

### Chat sessions (user story 3, 12 Dec)
The chat holds several sessions, each about one document or all of them. They stay in memory like the chat
before them, so the API did not change: a session sends its document id as `documentIds`, which retrieval
already filtered on, and a new test pins that down. Each session keeps its own follow-up history, so answers
about one document never steer questions about another. Deleting a document closes its sessions rather than
leaving them open with nothing to search. The per-question "Search in" picker was removed, because a session
about one document does the same job. At most 10 sessions are open at once. The session logic is plain
functions in `web/src/lib/sessions.ts`, tested without React.

### Deployment
Two Vercel projects deploy from this repo: `web/` and `api/` (Express preset). The Neon integration creates
the database in Singapore and sets `DATABASE_URL` on the API project, so the API's functions run in `sin1`, next
to it. Migrations run on the first request after a deploy, under an advisory lock, so a fresh database needs
no manual step. The Vercel GitHub app isn't installed on this repo, so deployments are created from a pushed
commit through Vercel's API instead of on every push.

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
   pipes, so formatting can differ but words can't. A second check now flags numbers in an answer
   that appear in none of its cited passages.
4. **pdf.js options from an older version.** The extraction code passed `isEvalSupported: false` and called
   `destroy()` on the loaded document, as older pdf.js versions allowed. pdf.js 6 has neither: the option is
   gone, and `destroy()` lives on the loading task. Caught by the first web typecheck. The code now destroys
   the loading task and passes `useWasm: false`: text extraction decodes no images, and the CSP allows no
   WebAssembly.
5. **Assuming Vercel would build the API like the local machine does.** The assistant put the app factory in
   `src/app.ts` and the Vercel entry in `src/index.ts`, assuming Vercel would use `index.ts`. Vercel's Express
   builder tries `app.*` before `index.*` and takes the first file that imports express, so it picked
   `app.ts`, which has no default export. The same first build also failed with TS2688 ("Cannot find type
   definition file for 'node'"). Vercel compiles through a temporary tsconfig in the OS temp folder that
   extends ours, and `types: ["node"]` was looked up from that folder. Caught by the first production build
   log. A script that mimics the builder reproduced the error locally. The fixes: rename the factory to
   `create-app.ts`, and set `typeRoots` so the lookup starts from `api/`.
6. **Choosing the chat model without checking its free-tier quota.** The assistant made `gemini-3.8-flash` the
   main chat model because the models page listed it as the newest stable Flash model. The first live test
   with the sample documents gave correct answers, but every one came from the fallback model, some after 37
   seconds. AI Studio's rate-limit page showed why: on the free tier, `gemini-3.8-flash` allows 5 requests a
   minute and 20 a day, and the retry loop spent its waits on a model that could not answer. Caught by
   printing which model answered each live question. The fix was to make `gemini-3.5-flash-lite` (500 a day)
   the main model. The same testing showed that short 503 "high demand" spells, not quotas, were the everyday
   failure, and that a second model didn't help with them. That led to the retry rounds described under Models.
7. **Table columns merged when a right-aligned column met a left-aligned one.** The extractor started a new
   cell only at gaps wider than 1.2 em. A right-aligned number followed by a left-aligned word sits only the
   two cell paddings apart (10 pt at 9.5 pt text), so four sample tables lost a column: "6,500 night" instead of
   "6,500 | night", and the leave table's header read "Carry forward Notice needed". Answers were still right,
   so the earlier checks, which looked at answers, missed it. It showed up in the quoted passages during the
   click-through on the live site. The fix splits at narrower gaps only where most rows of the table start
   text at the same x. Re-extracting all four sample PDFs changed exactly those four tables and left the
   annual report's identical.
8. **A sample table whose header was drawn over itself.** The generator gave the annual report's monthly
   operations tables six 69 pt columns and dropped the units from the titles to save room. Even so, "Median
   first response" and "Net promoter score" were wider than their columns, so the PDF printed them on top of
   their neighbours, and the extracted header became one cell ("Support ticketsMedian first responseNet
   promoter score"). The response times, data volumes and sensor counts had no units anywhere. Found while
   choosing a test question from the report's extracted text, not by any check. The generator now sizes each
   column to its title, puts the units back in the titles, and refuses any cell that does not fit its column.
9. **Making a random id while rendering.** For chat sessions the assistant created the first session's id
   with `crypto.randomUUID()` in a `useState` initialiser. Next.js prerenders the workspace on the server and
   reported it as an issue ("unstable value `crypto.randomUUID()` in a Client Component"), since the value
   would be fixed at prerender time and could differ from the browser's. Unit tests of the session logic could
   not catch it. It showed up as the dev overlay's "1 Issue" during the click-through. The fix gives the first
   session a fixed id and makes later ids only in event handlers.
