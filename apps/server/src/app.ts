import compression from 'compression';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';

import { UserStore } from './auth/users.js';
import type { Env } from './config/env.js';
import { DocumentStore } from './documents/store.js';
import { openDatabase } from './lib/database.js';
import { requireUser } from './middleware/auth.js';
import { errorHandler } from './middleware/error-handler.js';
import { notFound } from './middleware/not-found.js';
import { createRateLimiter } from './middleware/rate-limit.js';
import { requestLogger } from './middleware/request-logger.js';
import type { PagePreview } from './link-previews/page-preview.js';
import { createAuthRouter } from './routes/auth.js';
import { createDocumentsRouter } from './routes/documents.js';
import { healthRouter } from './routes/health.js';
import { createLinkPreviewRouter } from './routes/link-preview.js';
import { createSpreadsheetsRouter } from './routes/spreadsheets.js';
import { Hub } from './spreadsheets/hub.js';
import { SpreadsheetStore } from './spreadsheets/store.js';

export interface AppServices {
  store: SpreadsheetStore;
  users: UserStore;
  hub: Hub;
  documents: DocumentStore;
  /** The documents' event streams (a hub of its own, keyed by document id). */
  documentHub: Hub;
  /** Reads web pages for links' cards (see link-previews/); tests give their own. */
  pagePreview?: (url: URL) => Promise<PagePreview>;
}

/** Accounts, spreadsheets and documents in one SQLite database (`:memory:` keeps them in memory). */
export function createServices(databasePath: string): AppServices {
  const db = openDatabase(databasePath);
  const users = new UserStore(db);
  return {
    users,
    store: new SpreadsheetStore(db),
    hub: new Hub(),
    documents: new DocumentStore(db),
    documentHub: new Hub(),
  };
}

export function createApp(config: Env, services: AppServices = createServices(':memory:')) {
  const app = express();

  app.set('env', config.NODE_ENV);
  app.set('trust proxy', config.TRUST_PROXY);

  app.use(requestLogger);
  app.use(helmet());
  app.use(cors({ origin: config.CORS_ORIGINS, credentials: true }));
  app.use(compression());

  // Mounted before the rate limiter so load balancer probes are never throttled.
  app.use('/health', healthRouter);

  // Signing up and in (with its own, low limit on attempts).
  app.use(
    '/api/auth',
    express.json({ limit: '10kb' }),
    createAuthRouter(services.users, services.store, config),
  );

  // Everything else needs someone signed in.
  const signedIn = requireUser(services.users);

  // The spreadsheet API saves every 200 ms while someone edits and takes large snapshots, so it
  // has its own, higher limits.
  app.use(
    '/api/spreadsheets',
    createRateLimiter({ RATE_LIMIT_WINDOW_MS: 60_000, RATE_LIMIT_MAX: config.API_RATE_LIMIT_MAX }),
    signedIn,
    express.json({ limit: config.API_BODY_LIMIT }),
    createSpreadsheetsRouter(services.store, services.hub),
  );

  // Documents save as often, so they share those limits.
  app.use(
    '/api/documents',
    createRateLimiter({ RATE_LIMIT_WINDOW_MS: 60_000, RATE_LIMIT_MAX: config.API_RATE_LIMIT_MAX }),
    signedIn,
    express.json({ limit: config.API_BODY_LIMIT }),
    createDocumentsRouter(services.documents, services.documentHub),
  );

  // Link previews visit the pages people link to, so they have their own, lower limit (and can be
  // turned off).
  if (config.LINK_PREVIEWS) {
    app.use(
      '/api/link-preview',
      createRateLimiter({
        RATE_LIMIT_WINDOW_MS: 60_000,
        RATE_LIMIT_MAX: config.LINK_PREVIEW_RATE_LIMIT_MAX,
      }),
      signedIn,
      createLinkPreviewRouter(services.pagePreview),
    );
  }

  app.use(createRateLimiter(config));
  app.use(express.json({ limit: config.BODY_LIMIT }));
  app.use(express.urlencoded({ extended: false, limit: config.BODY_LIMIT }));

  // Mount feature routers here, e.g. app.use('/api/users', usersRouter);

  app.use(notFound);
  app.use(errorHandler);

  return app;
}
