import { Router } from 'express';
import type { Response } from 'express';
import { z } from 'zod';

import type { Env } from '../config/env.js';
import type { User, UserStore } from '../auth/users.js';
import { HttpError } from '../lib/http-error.js';
import { cookie, requireUser, SESSION_COOKIE, userOf } from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/rate-limit.js';
import type { SpreadsheetStore } from '../spreadsheets/store.js';

const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email({ error: 'Enter a valid email address' }).max(254));
const nameSchema = z.string().trim().min(1, 'Enter your name').max(100);
const passwordSchema = z
  .string()
  .min(8, 'Use 8 characters or more for your password')
  .max(200, 'Use 200 characters or fewer for your password');

/**
 * How long the session cookie is kept: longer than its session (400 days, the longest browsers
 * keep one), so a request after the session ends is told it expired rather than that no one
 * signed in (see requireUser).
 */
const COOKIE_MS = 400 * 24 * 60 * 60 * 1000;

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new HttpError(400, result.error.issues[0]?.message ?? 'Invalid request', 'INVALID_BODY');
  }
  return result.data;
}

/**
 * Accounts, with an email and password: sign up, sign in and out, and who's signed in. A session is
 * a cookie (httpOnly, SameSite=Lax) holding a random token; the first account made takes the
 * spreadsheets made before there were accounts.
 */
export function createAuthRouter(
  users: UserStore,
  store: SpreadsheetStore,
  config: Pick<Env, 'NODE_ENV' | 'AUTH_RATE_LIMIT_MAX'>,
) {
  const router = Router();
  // Guessing passwords is slowed down per IP.
  const limit = createRateLimiter({
    RATE_LIMIT_WINDOW_MS: 60_000,
    RATE_LIMIT_MAX: config.AUTH_RATE_LIMIT_MAX,
  });

  const signIn = (res: Response, user: User) => {
    const { token } = users.startSession(user.id);
    res.cookie(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: config.NODE_ENV === 'production',
      path: '/',
      maxAge: COOKIE_MS,
    });
  };

  router.post('/signup', limit, async (req, res) => {
    const body = parse(
      z.object({ name: nameSchema, email: emailSchema, password: passwordSchema }),
      req.body,
    );
    const first = users.count() === 0;
    const user = await users.create(body.email, body.name, body.password);
    if (!user) {
      throw new HttpError(409, 'An account with this email already exists', 'EMAIL_TAKEN');
    }
    if (first) store.claimUnowned(user.id);
    signIn(res, user);
    res.status(201).json({ user });
  });

  router.post('/login', limit, async (req, res) => {
    const body = parse(
      z.object({ email: emailSchema, password: z.string().min(1).max(200) }),
      req.body,
    );
    const user = await users.signIn(body.email, body.password);
    if (!user) throw new HttpError(401, 'Wrong email or password', 'INVALID_CREDENTIALS');
    signIn(res, user);
    res.json({ user });
  });

  router.post('/logout', (req, res) => {
    const token = cookie(req, SESSION_COOKIE);
    if (token) users.endSession(token);
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    res.status(204).end();
  });

  router.get('/me', requireUser(users), (_req, res) => {
    res.json({ user: userOf(res) });
  });

  router.patch('/me', requireUser(users), (req, res) => {
    const { name } = parse(z.object({ name: nameSchema }), req.body);
    res.json({ user: users.rename(userOf(res).id, name) });
  });

  return router;
}
