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
import { createSpreadsheetsRouter } from './routes/spreadsheets.js';
import { Hub } from './spreadsheets/hub.js';
import { SpreadsheetStore } from './spreadsheets/store.js';

export interface AppServices {
  store: SpreadsheetStore;
  hub: Hub;
}

export function createApp(
  config: Env,
  services: AppServices = { store: new SpreadsheetStore(':memory:'), hub: new Hub() },
) {
  const app = express();

  app.set('env', config.NODE_ENV);
  app.set('trust proxy', config.TRUST_PROXY);

  app.use(requestLogger);
  app.use(helmet());
  app.use(cors({ origin: config.CORS_ORIGINS, credentials: true }));
  app.use(compression());

  // Mounted before the rate limiter so load balancer probes are never throttled.
  app.use('/health', healthRouter);

  // The spreadsheet API saves every 200 ms while someone edits and takes large snapshots, so it
  // has its own, higher limits.
  app.use(
    '/api/spreadsheets',
    createRateLimiter({ RATE_LIMIT_WINDOW_MS: 60_000, RATE_LIMIT_MAX: config.API_RATE_LIMIT_MAX }),
    express.json({ limit: config.API_BODY_LIMIT }),
    createSpreadsheetsRouter(services.store, services.hub),
  );

  app.use(createRateLimiter(config));
  app.use(express.json({ limit: config.BODY_LIMIT }));
  app.use(express.urlencoded({ extended: false, limit: config.BODY_LIMIT }));

  // Mount feature routers here, e.g. app.use('/api/users', usersRouter);

  app.use(notFound);
  app.use(errorHandler);

  return app;
}
