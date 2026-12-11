import { randomUUID } from 'node:crypto';
import { clerkMiddleware, getAuth } from '@clerk/express';
import { sessionSchema, userIdSchema } from '@virallens/shared/api';
import cors from 'cors';
import express from 'express';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { documentRoutes } from './documents/routes.ts';
import type { DocumentsService } from './documents/service.ts';
import { ApiError, sendError } from './http-errors.ts';
import type { KnowledgeSearch } from './knowledge/search.ts';

export function createApp(config: {
  appOrigin: string;
  clerk: Parameters<typeof clerkMiddleware>[0];
  documents?: { service: DocumentsService; maxBytes: number; maxPages: number; search?: KnowledgeSearch };
})
{
  const app = express();

  app.disable('x-powered-by');

  app.use((_req, res, next) =>
  {
    res.setHeader('X-Request-Id', randomUUID());

    res.setHeader('Cache-Control', 'no-store');

    next();
  });

  app.use(cors({
    origin: (origin, callback) => callback(null, origin === config.appOrigin),
    methods: ['GET', 'POST'],
    allowedHeaders: ['Authorization', 'Content-Type', 'Idempotency-Key'],
    exposedHeaders: ['X-Request-Id', 'Retry-After'],
  }));

  app.get('/health', (_req, res) =>
  {
    res.json({ status: 'ok' });
  });

  const requireBearer: RequestHandler = (req, res, next) =>
  {
    if (!/^Bearer \S+$/i.test(req.get('Authorization') ?? ''))
    {
      sendError(res, 401, 'UNAUTHENTICATED', 'Sign in to continue.');

      return;
    }

    next();
  };

  const requireSubject: RequestHandler = (req, res, next) =>
  {
    for (const name of res.getHeaderNames())
    {
      if (name.startsWith('x-clerk-auth-')) res.removeHeader(name);
    }

    const auth = getAuth(req, { acceptsToken: 'session_token' });

    const subject = userIdSchema.safeParse(auth.userId);

    if (!auth.isAuthenticated || !subject.success)
    {
      sendError(res, 401, 'UNAUTHENTICATED', 'Sign in to continue.');

      return;
    }

    res.locals.userId = subject.data;

    next();
  };

  const auth = [requireBearer, clerkMiddleware({ ...config.clerk, authorizedParties: [config.appOrigin] }), requireSubject];

  const session: RequestHandler = (_req, res) =>
  {
    res.json(sessionSchema.parse({ userId: res.locals.userId }));
  };

  app.get('/api/session', auth, session);

  if (config.documents) app.use('/api/documents', auth, documentRoutes(config.documents.service, config.documents));

  app.use((_req, res) => sendError(res, 404, 'NOT_FOUND', 'Route not found.'));

  const unexpected: ErrorRequestHandler = (_error, _req, res, next) =>
  {
    if (res.headersSent)
    {
      next(_error);

      return;
    }

    if (_error instanceof ApiError)
    {
      if (_error.retryAfterSeconds !== undefined) res.setHeader('Retry-After', _error.retryAfterSeconds);

      sendError(res, _error.status, _error.code, _error.message);

      return;
    }

    console.error(JSON.stringify({ event: 'api_error', requestId: res.getHeader('X-Request-Id') }));

    sendError(res, 500, 'INTERNAL_ERROR', 'The request could not be completed.');
  };

  app.use(unexpected);

  return app;
}
