import { randomUUID } from 'node:crypto';
import type { clerkMiddleware } from '@clerk/express';
import { sessionSchema } from '@virallens/shared/api';
import cors from 'cors';
import express from 'express';
import type { RequestHandler } from 'express';
import { chatRoutes, sourceHandler } from '../chat/chat-router.ts';
import type { ChatsService } from '../chat/service.ts';
import { documentRoutes } from '../documents/documents-router.ts';
import type { DocumentsService } from '../documents/service.ts';
import { sendError } from '../http-errors.ts';
import { handleHttpError } from './middleware/error-handler.ts';
import { createSessionMiddleware } from './middleware/require-session.ts';
import type { KnowledgeSearch } from '../knowledge/search.ts';

export function createApp(config: {
  appOrigin: string;
  clerk: Parameters<typeof clerkMiddleware>[0];
  connectDatabase?: () => Promise<unknown>;
  documents?: { service: DocumentsService; maxBytes: number; maxPages: number; search?: KnowledgeSearch };
  chats?: ChatsService;
}) {
  const app = express();

  app.disable('x-powered-by');

  app.use((_req, res, next) => {
    res.setHeader('X-Request-Id', randomUUID());

    res.setHeader('Cache-Control', 'no-store');

    next();
  });

  app.use(cors({
    origin: (origin, callback) => callback(null, origin === config.appOrigin),
    methods: ['GET', 'POST', 'DELETE'],
    allowedHeaders: ['Authorization', 'Content-Type', 'Idempotency-Key'],
    exposedHeaders: ['X-Request-Id', 'Retry-After', 'Content-Disposition'],
  }));

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  const auth = createSessionMiddleware(config.clerk, config.appOrigin);

  const connectDatabase = config.connectDatabase;

  let databaseConnection: Promise<unknown> | undefined;

  // Share the initial handshake so parallel requests wait for the same result.
  const requireDatabase: RequestHandler = async (_req, _res, next) => {
    if (connectDatabase) {
      databaseConnection ??= connectDatabase().catch((error: unknown) => {
        databaseConnection = undefined;

        throw error;
      });

      await databaseConnection;
    }

    next();
  };

  const session: RequestHandler = (_req, res) => {
    res.json(sessionSchema.parse({ userId: res.locals.userId }));
  };

  app.get('/api/session', auth, session);

  if (config.chats) {
    app.use('/api/chats', auth, requireDatabase, chatRoutes(config.chats));

    app.get('/api/documents/:documentId/versions/:versionId/source', auth, requireDatabase, sourceHandler(config.chats));
  }

  if (config.documents) app.use('/api/documents', auth, requireDatabase, documentRoutes(config.documents.service, config.documents));

  app.use((_req, res) => sendError(res, 404, 'NOT_FOUND', 'Route not found.'));

  app.use(handleHttpError);

  return app;
}
