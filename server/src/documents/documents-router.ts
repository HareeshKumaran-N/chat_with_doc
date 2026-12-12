import { documentDeletionSchema, documentIdSchema, documentListQuerySchema, documentListSchema, knowledgeSearchQuerySchema } from '@virallens/shared/api';
import { json, Router } from 'express';
import type { RequestHandler } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { ApiError } from '../http-errors.ts';
import type { KnowledgeSearch } from '../knowledge/search.ts';
import type { DocumentsService } from './service.ts';
import { validateUpload } from './validate.ts';

const parameters = z.object({ id: documentIdSchema, versionId: documentIdSchema.optional() });

function ids(value: unknown) {
  const result = parameters.safeParse(value);

  if (!result.success) throw new ApiError(404, 'NOT_FOUND', 'Document not found.');

  return result.data;
}

export function documentRoutes(service: DocumentsService, limits: { maxBytes: number; maxPages: number; search?: KnowledgeSearch }) {
  const router = Router();

  const multipartLimits = {
    fileSize: limits.maxBytes + 1, files: 1, fields: 3, parts: 5, fieldNameSize: 32, fieldSize: 2048,
    fieldNestingDepth: 0, fieldArrayIndexLimit: 0,
  };

  const parseUpload = multer({ storage: multer.memoryStorage(), limits: multipartLimits }).single('file');

  const activeUsers = new Map<string, number>();

  let active = 0;

  const search = limits.search;

  const parseSearch = json({ limit: '4kb' });

  if (search) router.post('/search', (req, res, next) => {
    parseSearch(req, res, (error) => next(error ? new ApiError(400, 'INVALID_REQUEST', 'Send a valid search query.') : undefined));
  }, async (req, res) => {
    const query = knowledgeSearchQuerySchema.safeParse(req.body);

    if (!query.success) throw new ApiError(400, 'INVALID_REQUEST', 'Send a valid search query.');

    res.json(await search(res.locals.userId, query.data.q));
  });

  router.get('/', async (req, res) => {
    const query = documentListQuerySchema.safeParse(req.query);

    if (!query.success) throw new ApiError(400, 'INVALID_REQUEST', 'Invalid document pagination.');

    res.json(documentListSchema.parse(await service.list(res.locals.userId, query.data)));
  });

  router.get('/:id', async (req, res) => {
    res.json(await service.detail(res.locals.userId, ids(req.params).id));
  });

  router.delete('/:id', async (req, res) => {
    const deletion = documentDeletionSchema.parse(await service.requestDeletion(res.locals.userId, ids(req.params).id));

    res.status(deletion.lifecycle === 'DELETED' ? 200 : 202).json(deletion);
  });

  router.post('/:id/versions/:versionId/retry', async (req, res) => {
    const { id, versionId } = ids(req.params);

    if (!versionId) throw new ApiError(404, 'NOT_FOUND', 'Document not found.');

    res.status(202).json(await service.retry(res.locals.userId, id, versionId));
  });

  const upload: RequestHandler = async (req, res) => {
    const key = z.uuid().safeParse(req.get('Idempotency-Key'));

    const userId: string = res.locals.userId;

    const userActive = activeUsers.get(userId) ?? 0;

    if (!key.success) throw new ApiError(400, 'INVALID_REQUEST', 'Provide a valid upload idempotency key.');

    if (!req.is('multipart/form-data')) throw new ApiError(415, 'UNSUPPORTED_MEDIA', 'Use a multipart document upload.');

    if (active >= 4 || userActive >= 2) throw new ApiError(429, 'UPLOAD_BUSY', 'Too many uploads are in progress. Retry shortly.');

    active += 1;

    activeUsers.set(userId, userActive + 1);

    try {
      await new Promise<void>((resolve, reject) => {
        parseUpload(req, res, (error: unknown) => error ? reject(error) : resolve());
      }).catch((error: unknown) => {
        if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
          throw new ApiError(413, 'UPLOAD_TOO_LARGE', 'The file exceeds the upload size limit.');
        }

        throw new ApiError(400, 'INVALID_REQUEST', 'Send one file and valid document metadata.');
      });

      if (!req.file) throw new ApiError(400, 'INVALID_REQUEST', 'Choose one file to upload.');

      if (req.file.size > limits.maxBytes) throw new ApiError(413, 'UPLOAD_TOO_LARGE', 'The file exceeds the upload size limit.');

      const input = await validateUpload(req.file, req.body, limits.maxPages);

      const documentId = req.params.id;

      const result = documentId === undefined
        ? await service.upload(userId, key.data, input)
        : await service.replace(userId, ids(req.params).id, key.data, input);

      res.status(202).json(result);
    } finally {
      active -= 1;

      const count = (activeUsers.get(userId) ?? 1) - 1;

      if (count) activeUsers.set(userId, count);
      else activeUsers.delete(userId);
    }
  };

  router.post('/', upload);

  router.post('/:id/versions', upload);

  return router;
}
