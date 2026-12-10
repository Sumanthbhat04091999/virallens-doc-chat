import pg from 'pg';
import { attachDatabasePool } from '@vercel/functions';

export interface QueryResult<T> {
  rows: T[];
  rowCount: number | null;
}

/** The minimal query surface the app needs; implemented by node-postgres and by PGlite. */
export interface Queryable {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<QueryResult<T>>;
  /** Runs several statements without parameters (used by migrations). */
  exec(text: string): Promise<void>;
}

export interface Db extends Queryable {
  /** Runs `fn` inside one transaction; rolls back if it throws. */
  transaction<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** Production database: node-postgres pool (Neon's pooled connection string on Vercel). */
export function createPgDb(connectionString: string): Db {
  const pool = new pg.Pool({
    connectionString,
    max: 5,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
  });
  // On Vercel Fluid compute, release idle connections before the instance is suspended.
  attachDatabasePool(pool);

  const wrap = (client: pg.Pool | pg.PoolClient): Queryable => ({
    async query<T>(text: string, params?: unknown[]) {
      const result = await client.query(text, params as unknown[] | undefined);
      return { rows: result.rows as T[], rowCount: result.rowCount };
    },
    async exec(text: string) {
      await client.query(text);
    },
  });

  return {
    ...wrap(pool),
    async transaction<T>(fn: (q: Queryable) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn(wrap(client));
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

/**
 * Local/test database: PGlite (Postgres compiled to WebAssembly) with pgvector.
 * Lets `npm start` and the test suite run with no Postgres install. Never used in production.
 */
export async function createPgliteDb(dataDir?: string): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite');
  const { vector } = await import('@electric-sql/pglite-pgvector');
  const db = await PGlite.create({ dataDir, extensions: { vector } });

  type PgliteLike = {
    query<T>(text: string, params?: unknown[]): Promise<{ rows: T[]; affectedRows?: number }>;
    exec(text: string): Promise<unknown>;
  };
  const wrap = (client: PgliteLike): Queryable => ({
    async query<T>(text: string, params?: unknown[]) {
      const result = await client.query<T>(text, params);
      return { rows: result.rows, rowCount: result.affectedRows ?? null };
    },
    async exec(text: string) {
      await client.exec(text);
    },
  });

  return {
    ...wrap(db),
    transaction: <T>(fn: (q: Queryable) => Promise<T>) => db.transaction((tx) => fn(wrap(tx))),
    close: () => db.close(),
  };
}

/** Wraps a Db that is created asynchronously, so the Express app can be exported synchronously. */
export function lazyDb(factory: () => Promise<Db>): Db {
  let instance: Promise<Db> | undefined;
  const get = () => (instance ??= factory());
  return {
    query: async <T,>(text: string, params?: unknown[]) => (await get()).query<T>(text, params),
    exec: async (text: string) => (await get()).exec(text),
    transaction: async <T,>(fn: (q: Queryable) => Promise<T>) => (await get()).transaction(fn),
    close: async () => {
      if (instance) await (await instance).close();
    },
  };
}
