import type { Response } from 'express';
import type { apiErrorSchema } from '@virallens/shared/api';
import type { z } from 'zod';

type ApiErrorCode = z.infer<typeof apiErrorSchema>['code'];

export class ApiError extends Error
{
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly retryAfterSeconds?: number;

  constructor(status: number, code: ApiErrorCode, message: string, retryAfterSeconds?: number)
  {
    super(message);

    this.status = status;

    this.code = code;

    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function sendError(res: Response, status: number, code: ApiErrorCode, message: string)
{
  res.status(status).json({ code, message, requestId: res.getHeader('X-Request-Id') });
}
