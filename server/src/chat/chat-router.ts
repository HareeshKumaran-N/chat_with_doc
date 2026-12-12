import { chatHistorySchema, chatTurnResultSchema, chatTurnSchema, conversationListSchema, documentIdSchema } from '@virallens/shared/api';
import { json, Router } from 'express';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import { ApiError } from '../http-errors.ts';
import type { ChatsService } from './service.ts';

const cursorQuery = z.strictObject({ cursor: documentIdSchema.optional() });

function parsePaginationCursor(input: unknown) {
  const result = cursorQuery.safeParse(input);

  if (!result.success) throw new ApiError(400, 'INVALID_REQUEST', 'Invalid pagination cursor.');

  return result.data.cursor;
}

function parseRouteId(input: unknown) {
  const result = documentIdSchema.safeParse(input);

  if (!result.success) throw new ApiError(404, 'NOT_FOUND', 'Chat or source not found.');

  return result.data;
}

export function chatRoutes(service: ChatsService) {
  const router = Router();

  const parse = json({ limit: '4kb' });

  router.post('/', async (_req, res) => {
    res.status(201).json(await service.create(res.locals.userId));
  });

  router.get('/', async (req, res) => {
    res.json(conversationListSchema.parse(await service.list(res.locals.userId, parsePaginationCursor(req.query))));
  });

  router.get('/:id/messages', async (req, res) => {
    res.json(chatHistorySchema.parse(await service.history(res.locals.userId, parseRouteId(req.params.id), parsePaginationCursor(req.query))));
  });

  router.post('/:id/messages', (req, res, next) => {
    parse(req, res, (error) => next(error ? new ApiError(400, 'INVALID_REQUEST', 'Send a valid chat question.') : undefined));
  }, async (req, res) => {
    const question = chatTurnSchema.safeParse(req.body);

    if (!question.success) throw new ApiError(400, 'INVALID_REQUEST', 'Send a valid chat question.');

    res.json(chatTurnResultSchema.parse(await service.send(res.locals.userId, parseRouteId(req.params.id), question.data)));
  });

  return router;
}

export function sourceHandler(service: ChatsService): RequestHandler {
  return async (req, res) => {
    const result = await service.original(res.locals.userId, parseRouteId(req.params.documentId), parseRouteId(req.params.versionId));

    res.attachment(result.filename);

    res.setHeader('Content-Type', 'application/octet-stream');

    res.setHeader('X-Content-Type-Options', 'nosniff');

    res.send(result.bytes);
  };
}
