import { createHash, randomBytes } from 'node:crypto';
import type { CookieOptions } from 'express';
import type { Db } from '../db/db.js';

export const SESSION_COOKIE = 'sid';
const SESSION_DAYS = 30;

export interface SessionUser {
  id: string;
  email: string;
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function cookieOptions(secure: boolean): CookieOptions {
  // The web app proxies /api/* to this API, so from the browser's point of view the cookie is
  // first-party on the web origin. HttpOnly keeps it away from scripts; SameSite=Lax blocks CSRF.
  return { httpOnly: true, secure, sameSite: 'lax', path: '/', maxAge: SESSION_DAYS * 24 * 60 * 60 * 1000 };
}

/** Creates a session row and returns the raw token for the cookie. Only its hash is stored. */
export async function createSession(db: Db, userId: string): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await db.query(
    `INSERT INTO sessions (token_hash, user_id, expires_at)
     VALUES ($1, $2, now() + make_interval(days => $3))`,
    [hashToken(token), userId, SESSION_DAYS],
  );
  // Opportunistic cleanup of this user's expired sessions.
  await db.query('DELETE FROM sessions WHERE user_id = $1 AND expires_at < now()', [userId]);
  return token;
}

export async function findSessionUser(db: Db, token: string): Promise<SessionUser | null> {
  const { rows } = await db.query<SessionUser>(
    `SELECT u.id, u.email
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [hashToken(token)],
  );
  return rows[0] ?? null;
}

export async function deleteSession(db: Db, token: string): Promise<void> {
  await db.query('DELETE FROM sessions WHERE token_hash = $1', [hashToken(token)]);
}
