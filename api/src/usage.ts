import type { Queryable } from './db/db.js';

export type UsageField = 'questions' | 'embedded_chunks';

const TODAY = "(now() AT TIME ZONE 'utc')::date";

/** How much of today's allowance is left. Call inside withUser (RLS scopes usage_daily). */
export async function remainingToday(q: Queryable, field: UsageField, limit: number): Promise<number> {
  const { rows } = await q.query<{ used: number }>(
    `SELECT coalesce((SELECT ${field} FROM usage_daily WHERE day = ${TODAY}), 0)::int AS used`,
  );
  return Math.max(0, limit - (rows[0]?.used ?? 0));
}

/** Atomically adds `amount` to today's counter if that stays within `limit`. Returns false if it would not. */
export async function consumeToday(
  q: Queryable,
  userId: string,
  field: UsageField,
  amount: number,
  limit: number,
): Promise<boolean> {
  if (amount > limit) return false;
  const { rows } = await q.query(
    `INSERT INTO usage_daily (user_id, day, ${field}) VALUES ($1, ${TODAY}, $2)
     ON CONFLICT (user_id, day) DO UPDATE SET ${field} = usage_daily.${field} + EXCLUDED.${field}
     WHERE usage_daily.${field} + EXCLUDED.${field} <= $3
     RETURNING 1`,
    [userId, amount, limit],
  );
  return rows.length > 0;
}
