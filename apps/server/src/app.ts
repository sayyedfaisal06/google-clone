import compression from 'compression';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';

import type { Env } from './config/env.js';
import { errorHandler } from './middleware/error-handler.js';
import { notFound } from './middleware/not-found.js';
import { createRateLimiter } from './middleware/rate-limit.js';
import { requestLogger } from './middleware/request-logger.js';
import { healthRouter } from './routes/health.js';

export function createApp(config: Env) {
  const app = express();

  app.set('env', config.NODE_ENV);
  app.set('trust proxy', config.TRUST_PROXY);

  app.use(requestLogger);
  app.use(helmet());
  app.use(cors({ origin: config.CORS_ORIGINS, credentials: true }));
  app.use(compression());

  // Mounted before the rate limiter so load balancer probes are never throttled.
  app.use('/health', healthRouter);

  app.use(createRateLimiter(config));
  app.use(express.json({ limit: config.BODY_LIMIT }));
  app.use(express.urlencoded({ extended: false, limit: config.BODY_LIMIT }));

  // Mount feature routers here, e.g. app.use('/api/users', usersRouter);

  app.use(notFound);
  app.use(errorHandler);

  return app;
}
