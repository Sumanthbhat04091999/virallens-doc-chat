import { Router } from 'express';
import { z } from 'zod';
import type { Deps } from '../deps.js';
import { HttpError } from '../http.js';
import { currentUser, readSessionToken, requireUser } from './middleware.js';
import { dummyHash, hashPassword, verifyPassword } from './password.js';
import { cookieOptions, createSession, deleteSession, findSessionUser, SESSION_COOKIE } from './sessions.js';

const email = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email({ message: 'Enter a valid email address.' }));

const SignupBody = z.object({
  email,
  password: z.string().min(8, 'Use a password with at least 8 characters.').max(200),
});

const LoginBody = z.object({ email, password: z.string().min(1).max(200) });

const DeleteAccountBody = z.object({ password: z.string().min(1).max(200) });

const MAX_LOGIN_FAILURES = 10;
const FAILURE_WINDOW_MINUTES = 15;

export function authRoutes(deps: Deps): Router {
  const router = Router();
  const { db } = deps;
  const setSessionCookie = (res: import('express').Response, token: string) =>
    res.cookie(SESSION_COOKIE, token, cookieOptions(deps.config.isProduction));

  router.post('/signup', async (req, res) => {
    const body = SignupBody.parse(req.body);
    const passwordHash = await hashPassword(body.password);
    const { rows } = await db.query<{ id: string; email: string }>(
      `INSERT INTO users (email, password_hash) VALUES ($1, $2)
       ON CONFLICT ((lower(email))) DO NOTHING
       RETURNING id, email`,
      [body.email, passwordHash],
    );
    const user = rows[0];
    if (!user) throw new HttpError(409, 'An account with this email already exists. Try signing in.');
    setSessionCookie(res, await createSession(db, user.id));
    res.status(201).json({ user });
  });

  router.post('/login', async (req, res) => {
    const body = LoginBody.parse(req.body);
    const failures = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM login_failures
        WHERE email = $1 AND failed_at > now() - make_interval(mins => $2)`,
      [body.email, FAILURE_WINDOW_MINUTES],
    );
    if ((failures.rows[0]?.n ?? 0) >= MAX_LOGIN_FAILURES) {
      throw new HttpError(429, 'Too many failed attempts. Wait 15 minutes and try again.');
    }

    const { rows } = await db.query<{ id: string; email: string; password_hash: string }>(
      'SELECT id, email, password_hash FROM users WHERE lower(email) = $1',
      [body.email],
    );
    const user = rows[0];
    // Always run scrypt, so response time does not reveal whether the email exists.
    const ok = await verifyPassword(body.password, user?.password_hash ?? (await dummyHash()));
    if (!user || !ok) {
      await db.query('INSERT INTO login_failures (email) VALUES ($1)', [body.email]);
      await db.query("DELETE FROM login_failures WHERE failed_at < now() - interval '1 day'");
      throw new HttpError(401, 'Wrong email or password.');
    }
    await db.query('DELETE FROM login_failures WHERE email = $1', [body.email]);
    setSessionCookie(res, await createSession(db, user.id));
    res.json({ user: { id: user.id, email: user.email } });
  });

  router.post('/logout', async (req, res) => {
    const token = readSessionToken(req.cookies);
    if (token) await deleteSession(db, token);
    res.clearCookie(SESSION_COOKIE, cookieOptions(deps.config.isProduction));
    res.status(204).end();
  });

  /** Who is signed in. Answers 200 with user: null when nobody is, so pages can check quietly. */
  router.get('/me', async (req, res) => {
    const token = readSessionToken(req.cookies);
    const user = token ? await findSessionUser(db, token) : null;
    if (token && !user) res.clearCookie(SESSION_COOKIE, cookieOptions(deps.config.isProduction));
    res.json({ user });
  });

  /** Deletes the account and, through ON DELETE CASCADE, every document, passage and session. */
  router.post('/account/delete', requireUser(deps), async (req, res) => {
    const body = DeleteAccountBody.parse(req.body);
    const user = currentUser(res);
    const { rows } = await db.query<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [
      user.id,
    ]);
    if (!rows[0] || !(await verifyPassword(body.password, rows[0].password_hash))) {
      throw new HttpError(401, 'That password is not correct.');
    }
    await db.query('DELETE FROM users WHERE id = $1', [user.id]);
    res.clearCookie(SESSION_COOKIE, cookieOptions(deps.config.isProduction));
    res.status(204).end();
  });

  return router;
}
