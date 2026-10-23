import type { Request, RequestHandler, Response } from 'express';

import type { User, UserStore } from '../auth/users.js';
import { HttpError } from '../lib/http-error.js';

/** The session cookie: an opaque token (see UserStore.startSession). */
export const SESSION_COOKIE = 'sid';

/** A cookie sent with a request (Express doesn't read them itself). */
export function cookie(req: Request, name: string): string | undefined {
  for (const part of req.headers.cookie?.split(';') ?? []) {
    const at = part.indexOf('=');
    if (at !== -1 && part.slice(0, at).trim() === name) {
      try {
        return decodeURIComponent(part.slice(at + 1).trim());
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

/**
 * Who sent a request, from its session cookie (as `res.locals.user`). 401 if no one is signed in:
 * SESSION_EXPIRED when the cookie's session has ended, so the app can bring them back to where
 * they were once they sign in again (which replaces the cookie; signing out clears it);
 * UNAUTHENTICATED without a cookie.
 */
export function requireUser(users: UserStore): RequestHandler {
  return (req, res, next) => {
    const token = cookie(req, SESSION_COOKIE);
    const user = token ? users.sessionUser(token) : undefined;
    if (!user && token) {
      throw new HttpError(401, 'Your session has expired. Sign in again.', 'SESSION_EXPIRED');
    }
    if (!user) throw new HttpError(401, 'Sign in to continue', 'UNAUTHENTICATED');
    res.locals.user = user;
    next();
  };
}

/** The signed-in user of a request that went through requireUser. */
export function userOf(res: Response): User {
  const user = res.locals.user as User | undefined;
  if (!user) throw new HttpError(401, 'Sign in to continue', 'UNAUTHENTICATED');
  return user;
}
