import { rateLimit } from 'express-rate-limit';

import type { Env } from '../config/env.js';
import { HttpError } from '../lib/http-error.js';

// Uses the in-memory store, which is per-process. When running multiple instances,
// switch to a shared store (e.g. rate-limit-redis) so limits apply across all of them.
export function createRateLimiter(config: Pick<Env, 'RATE_LIMIT_WINDOW_MS' | 'RATE_LIMIT_MAX'>) {
  return rateLimit({
    windowMs: config.RATE_LIMIT_WINDOW_MS,
    limit: config.RATE_LIMIT_MAX,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_req, _res, next) => {
      next(new HttpError(429, 'Too many requests, please try again later', 'RATE_LIMITED'));
    },
  });
}
