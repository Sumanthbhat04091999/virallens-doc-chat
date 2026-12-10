import type { RequestHandler, Response } from 'express';
import type { Deps } from '../deps.js';
import { HttpError } from '../http.js';
import { cookieOptions, findSessionUser, SESSION_COOKIE, type SessionUser } from './sessions.js';

export function readSessionToken(cookies: unknown): string | undefined {
  const token = (cookies as Record<string, unknown> | undefined)?.[SESSION_COOKIE];
  return typeof token === 'string' && token.length >= 20 && token.length <= 200 ? token : undefined;
}

/** Rejects the request with 401 unless it carries a valid session cookie. */
export function requireUser(deps: Deps): RequestHandler {
  return async (req, res, next) => {
    const token = readSessionToken(req.cookies);
    if (!token) throw new HttpError(401, 'Please sign in.');
    const user = await findSessionUser(deps.db, token);
    if (!user) {
      res.clearCookie(SESSION_COOKIE, cookieOptions(deps.config.isProduction));
      throw new HttpError(401, 'Your session has ended. Please sign in again.');
    }
    res.locals.user = user;
    next();
  };
}

export function currentUser(res: Response): SessionUser {
  const user = res.locals.user as SessionUser | undefined;
  if (!user) throw new HttpError(401, 'Please sign in.');
  return user;
}
