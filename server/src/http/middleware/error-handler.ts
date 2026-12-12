import type { ErrorRequestHandler } from 'express';
import { MongoNetworkError, MongoServerSelectionError, MongoTopologyClosedError } from 'mongodb';
import { ApiError, sendError } from '../../http-errors.ts';

// Return safe errors and correlate unexpected failures with the request ID.
export const handleHttpError: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) {
    next(error);

    return;
  }

  if (error instanceof ApiError) {

    if (error.retryAfterSeconds !== undefined) res.setHeader('Retry-After', error.retryAfterSeconds);

    sendError(res, error.status, error.code, error.message);

    return;
  }

  const requestId = res.getHeader('X-Request-Id');

  if (error instanceof MongoServerSelectionError || error instanceof MongoNetworkError || error instanceof MongoTopologyClosedError) {
    console.error(JSON.stringify({ event: 'database_unavailable', requestId, errorType: error.name }));

    sendError(res, 503, 'DATABASE_UNAVAILABLE', 'The database is temporarily unavailable. Try again shortly.');

    return;
  }

  console.error(JSON.stringify({ event: 'apierror', requestId }));

  sendError(res, 500, 'INTERNAL_ERROR', 'The request could not be completed.');
};
