import type { ErrorRequestHandler } from 'express';

import { HttpError } from '../lib/http-error.js';

interface ErrorBody {
  status: number;
  message: string;
  code?: string;
}

// Errors from Express' own middleware (e.g. body-parser) follow the http-errors shape,
// where `expose` marks messages that are safe to send to the client.
function isExposableError(err: unknown): err is { status: number; message: string; type?: string } {
  return (
    typeof err === 'object' &&
    err !== null &&
    'status' in err &&
    typeof err.status === 'number' &&
    'expose' in err &&
    err.expose === true
  );
}

function toErrorBody(err: unknown, isProduction: boolean): ErrorBody {
  if (err instanceof HttpError) {
    return { status: err.status, message: err.message, ...(err.code && { code: err.code }) };
  }
  if (isExposableError(err)) {
    return { status: err.status, message: err.message, ...(err.type && { code: err.type }) };
  }
  return {
    status: 500,
    message: !isProduction && err instanceof Error ? err.message : 'Internal Server Error',
  };
}

export const errorHandler: ErrorRequestHandler = (err, req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }

  const { status, message, code } = toErrorBody(err, req.app.get('env') === 'production');

  if (status >= 500) {
    req.log.error({ err }, 'Unhandled error');
  }

  res.status(status).json({
    error: { message, ...(code && { code }), requestId: req.id },
  });
};
