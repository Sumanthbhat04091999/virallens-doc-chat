import type { Db, Queryable } from './db.js';

/**
 * Runs `fn` in a transaction as the restricted `docchat_app` role with `app.user_id` set,
 * so Postgres row-level security only exposes this user's documents, passages and usage.
 * Every read or write of user data must go through here.
 */
export function withUser<T>(db: Db, userId: string, fn: (q: Queryable) => Promise<T>): Promise<T> {
  return db.transaction(async (q) => {
    await q.query("SELECT set_config('role', 'docchat_app', true), set_config('app.user_id', $1, true)", [
      userId,
    ]);
    return fn(q);
  });
}
