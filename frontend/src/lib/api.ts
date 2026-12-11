import { apiErrorSchema, documentListSchema, documentSummarySchema, sessionSchema } from '@virallens/shared/api';
import type { z } from 'zod';

function apiUrl(path: string)
{
  const baseUrl = new URL(process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:3001');

  if (!['http:', 'https:'].includes(baseUrl.protocol) || baseUrl.username || baseUrl.password)
  {
    throw new Error('The API address is invalid.');
  }

  return new URL(path, baseUrl);
}

export async function getApiSession(token: string)
{
  const response = await fetch(apiUrl('/api/session'), {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(8_000),
  });

  if (!response.ok)
  {
    const error = apiErrorSchema.safeParse(await response.json().catch(() => null));

    throw new Error(error.success && error.data.code === 'UNAUTHENTICATED'
      ? 'Your session expired. Sign in again and retry.'
      : 'The API could not verify your session.');
  }

  return sessionSchema.parse(await response.json());
}

export class DocumentRequestError extends Error
{
  readonly code: string;

  constructor(message: string, code: string)
  {
    super(message);

    this.code = code;
  }
}

async function documentRequest<T>(token: string, path: string, schema: z.ZodType<T>, init?: RequestInit, timeout = 8_000)
{
  const headers = new Headers(init?.headers);

  headers.set('Authorization', `Bearer ${token}`);

  const response = await fetch(apiUrl(path), {
    ...init, headers, cache: 'no-store', redirect: 'error',
    signal: init?.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout),
  });

  if (!response.ok)
  {
    const error = apiErrorSchema.safeParse(await response.json().catch(() => null));

    if (error.success) throw new DocumentRequestError(error.data.message, error.data.code);

    throw new Error('The document request could not be completed.');
  }

  return schema.parse(await response.json());
}

export function listDocuments(token: string, cursor?: string)
{
  const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';

  return documentRequest(token, `/api/documents${query}`, documentListSchema);
}

export function getDocument(token: string, id: string, signal: AbortSignal)
{
  return documentRequest(token, `/api/documents/${id}`, documentSummarySchema, { signal });
}

export function uploadDocument(token: string, body: FormData, key: string)
{
  return documentRequest(token, '/api/documents', documentSummarySchema, {
    method: 'POST', body, headers: { 'Idempotency-Key': key },
  }, 120_000);
}

export function retryDocument(token: string, documentId: string, versionId: string)
{
  return documentRequest(token, `/api/documents/${documentId}/versions/${versionId}/retry`, documentSummarySchema, {
    method: 'POST',
  }, 20_000);
}
