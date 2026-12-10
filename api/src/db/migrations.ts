import type { Db } from './db.js';

/**
 * Schema migrations, applied in order and recorded in schema_migrations.
 * They run automatically on the first request after a deploy (guarded by an advisory lock),
 * so a fresh Neon database needs no manual step.
 */
const MIGRATIONS: { id: string; sql: string }[] = [
  {
    id: '001_init',
    sql: /* sql */ `
      CREATE EXTENSION IF NOT EXISTS vector;

      CREATE TABLE users (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        email text NOT NULL,
        password_hash text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE UNIQUE INDEX users_email_key ON users (lower(email));

      -- Database sessions: the cookie holds a random token; only its SHA-256 is stored.
      CREATE TABLE sessions (
        token_hash text PRIMARY KEY,
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL
      );
      CREATE INDEX sessions_user_id_idx ON sessions (user_id);

      CREATE TABLE login_failures (
        email text NOT NULL,
        failed_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX login_failures_email_idx ON login_failures (email, failed_at);

      -- A document is the logical file ("Employee handbook"); each upload is a version.
      CREATE TABLE documents (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX documents_user_id_idx ON documents (user_id);

      CREATE TABLE document_versions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        version int NOT NULL,
        filename text NOT NULL,
        mime_type text NOT NULL,
        size_bytes bigint NOT NULL,
        page_count int NOT NULL,
        locator_kind text NOT NULL CHECK (locator_kind IN ('page', 'section')),
        status text NOT NULL CHECK (status IN ('uploading', 'ready')),
        embedding_model text NOT NULL,
        chunk_count int NOT NULL DEFAULT 0,
        empty_pages int NOT NULL DEFAULT 0,
        flagged_chunks int NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now(),
        ready_at timestamptz,
        UNIQUE (document_id, version)
      );
      -- The database itself guarantees a document never has two live versions.
      CREATE UNIQUE INDEX document_versions_one_ready ON document_versions (document_id) WHERE status = 'ready';
      CREATE INDEX document_versions_user_id_idx ON document_versions (user_id);

      -- Passages (chunks) with their embedding and a full-text index.
      CREATE TABLE chunks (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        version_id uuid NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
        document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        page int NOT NULL,
        seq int NOT NULL,
        content text NOT NULL,
        flagged boolean NOT NULL DEFAULT false,
        embedding vector(768) NOT NULL,
        tsv tsvector GENERATED ALWAYS AS (to_tsvector('english', content)) STORED,
        UNIQUE (version_id, page, seq)
      );
      CREATE INDEX chunks_user_id_idx ON chunks (user_id);
      CREATE INDEX chunks_tsv_idx ON chunks USING gin (tsv);

      CREATE TABLE usage_daily (
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        day date NOT NULL,
        questions int NOT NULL DEFAULT 0,
        embedded_chunks int NOT NULL DEFAULT 0,
        PRIMARY KEY (user_id, day)
      );

      -- Row-level security. Every request that touches user data switches to the docchat_app role
      -- and sets app.user_id (see withUser). The policies then hide every other user's rows,
      -- even if a query forgets its WHERE user_id = ... clause.
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'docchat_app') THEN
          CREATE ROLE docchat_app NOLOGIN;
        END IF;
      END
      $$;
      GRANT docchat_app TO CURRENT_USER;
      GRANT USAGE ON SCHEMA public TO docchat_app;
      GRANT SELECT, INSERT, UPDATE, DELETE ON documents, document_versions, chunks, usage_daily TO docchat_app;

      ALTER TABLE documents ENABLE ROW LEVEL SECURITY;
      ALTER TABLE document_versions ENABLE ROW LEVEL SECURITY;
      ALTER TABLE chunks ENABLE ROW LEVEL SECURITY;
      ALTER TABLE usage_daily ENABLE ROW LEVEL SECURITY;

      CREATE POLICY own_rows ON documents TO docchat_app
        USING (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid)
        WITH CHECK (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid);
      CREATE POLICY own_rows ON document_versions TO docchat_app
        USING (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid)
        WITH CHECK (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid);
      CREATE POLICY own_rows ON chunks TO docchat_app
        USING (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid)
        WITH CHECK (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid);
      CREATE POLICY own_rows ON usage_daily TO docchat_app
        USING (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid)
        WITH CHECK (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid);
    `,
  },
];

export async function migrate(db: Db): Promise<string[]> {
  return db.transaction(async (q) => {
    await q.query('SELECT pg_advisory_xact_lock(4207320511)');
    await q.exec(
      'CREATE TABLE IF NOT EXISTS schema_migrations (id text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())',
    );
    const { rows } = await q.query<{ id: string }>('SELECT id FROM schema_migrations');
    const done = new Set(rows.map((r) => r.id));
    const applied: string[] = [];
    for (const migration of MIGRATIONS) {
      if (done.has(migration.id)) continue;
      await q.exec(migration.sql);
      await q.query('INSERT INTO schema_migrations (id) VALUES ($1)', [migration.id]);
      applied.push(migration.id);
    }
    return applied;
  });
}

/** Memoised migration for request handlers: runs once per process, retried if it failed. */
export function createMigrator(db: Db): () => Promise<void> {
  let running: Promise<void> | undefined;
  return () => {
    running ??= migrate(db).then(
      () => undefined,
      (error: unknown) => {
        running = undefined;
        throw error;
      },
    );
    return running;
  };
}
