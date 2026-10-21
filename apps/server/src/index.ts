import { createApp } from './app.js';
import { env } from './config/env.js';
import { logger } from './lib/logger.js';
import { Hub } from './spreadsheets/hub.js';
import { SpreadsheetStore } from './spreadsheets/store.js';

const store = new SpreadsheetStore(env.DATABASE_PATH);
const hub = new Hub();
const app = createApp(env, { store, hub });

const server = app.listen(env.PORT, env.HOST, (err) => {
  if (err) {
    logger.fatal({ err }, 'Failed to start server');
    process.exit(1);
  }
  logger.info(`Server listening on http://${env.HOST}:${env.PORT}`);
});

// Keep idle connections open longer than a typical load balancer idle timeout (60s),
// otherwise the LB may reuse a socket the server already closed and return a 502.
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;

let shuttingDown = false;

function shutdown(signal: NodeJS.Signals) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'Shutting down');

  const forceExit = setTimeout(() => {
    logger.error('Shutdown timed out, forcing exit');
    process.exit(1);
  }, env.SHUTDOWN_TIMEOUT_MS);
  forceExit.unref();

  server.close((err) => {
    if (err) {
      logger.error({ err }, 'Error while closing server');
      process.exit(1);
    }
    store.close();
    logger.info('Server closed');
    process.exit(0);
  });
  // Event streams never go idle on their own.
  hub.closeAll();
  server.closeIdleConnections();
}

process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);

process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'Uncaught exception');
  process.exit(1);
});

process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'Unhandled promise rejection');
  process.exit(1);
});
