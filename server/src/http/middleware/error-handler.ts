import type { ErrorRequestHandler } from 'express';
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

  console.error(JSON.stringify({ event: 'apierror', requestId: res.getHeader('X-Request-Id') }));

  sendError(res, 500, 'INTERNAL_ERROR', 'The request could not be completed.');
};
