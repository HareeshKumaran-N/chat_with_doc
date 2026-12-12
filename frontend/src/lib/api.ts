import {
  apiErrorSchema, chatHistorySchema, chatTurnResultSchema, conversationListSchema, conversationSchema,
  documentDeletionSchema, documentListSchema, documentSummarySchema, sessionSchema,
} from '@virallens/shared/api';
import type { z } from 'zod';

function apiUrl(path: string) {
  const baseUrl = new URL(process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:3001');

  if (!['http:', 'https:'].includes(baseUrl.protocol) || baseUrl.username || baseUrl.password) {
    throw new Error('The API address is invalid.');
  }

  return new URL(path, baseUrl);
}

export async function getApiSession(token: string) {
  const response = await fetch(apiUrl('/api/session'), {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(8_000),
  });

  if (!response.ok) {
    const error = apiErrorSchema.safeParse(await response.json().catch(() => null));

    throw new Error(error.success && error.data.code === 'UNAUTHENTICATED'
      ? 'Your session expired. Sign in again and retry.'
      : 'The API could not verify your session.');
  }

  return sessionSchema.parse(await response.json());
}

export class DocumentRequestError extends Error {
  readonly code: string;
  readonly retryAfter?: number;

  constructor(message: string, code: string, retryAfter?: number) {
    super(message);

    this.code = code;

    this.retryAfter = retryAfter;
  }
}

async function documentRequest<T>(token: string, path: string, schema: z.ZodType<T>, init?: RequestInit, timeout = 8_000) {
  const headers = new Headers(init?.headers);

  headers.set('Authorization', `Bearer ${token}`);

  const response = await fetch(apiUrl(path), {
    ...init, headers, cache: 'no-store', redirect: 'error',
    signal: init?.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout),
  });

  if (!response.ok) {
    const error = apiErrorSchema.safeParse(await response.json().catch(() => null));

    const retryAfter = response.headers.get('Retry-After');

    if (error.success) throw new DocumentRequestError(
      error.data.message, error.data.code, retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) : undefined,
    );

    throw new Error('The document request could not be completed.');
  }

  return schema.parse(await response.json());
}

export function listDocuments(token: string, cursor?: string) {
  const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';

  return documentRequest(token, `/api/documents${query}`, documentListSchema);
}

export function getDocument(token: string, id: string, signal: AbortSignal) {
  return documentRequest(token, `/api/documents/${id}`, documentSummarySchema, { signal });
}

export function uploadDocument(token: string, body: FormData, key: string) {
  return documentRequest(token, '/api/documents', documentSummarySchema, {
    method: 'POST', body, headers: { 'Idempotency-Key': key },
  }, 120_000);
}

export function retryDocument(token: string, documentId: string, versionId: string) {
  return documentRequest(token, `/api/documents/${documentId}/versions/${versionId}/retry`, documentSummarySchema, {
    method: 'POST',
  }, 20_000);
}

export function replaceDocument(token: string, documentId: string, body: FormData, key: string) {
  return documentRequest(token, `/api/documents/${documentId}/versions`, documentSummarySchema, {
    method: 'POST', body, headers: { 'Idempotency-Key': key },
  }, 120_000);
}

export function deleteDocument(token: string, documentId: string) {
  return documentRequest(token, `/api/documents/${documentId}`, documentDeletionSchema, { method: 'DELETE' });
}

export function createChat(token: string) {
  return documentRequest(token, '/api/chats', conversationSchema, { method: 'POST' });
}

export function listChats(token: string, cursor?: string) {
  return documentRequest(token, `/api/chats${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`, conversationListSchema);
}

export function getChatMessages(token: string, chatId: string, cursor?: string) {
  const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';

  return documentRequest(token, `/api/chats/${chatId}/messages${query}`, chatHistorySchema);
}

export function sendChatQuestion(token: string, chatId: string, question: string, requestId: string) {
  return documentRequest(token, `/api/chats/${chatId}/messages`, chatTurnResultSchema, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question, requestId }),
  }, 90_000);
}

export async function downloadSource(token: string, documentId: string, versionId: string) {
  const response = await fetch(apiUrl(`/api/documents/${documentId}/versions/${versionId}/source`), {
    headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(35_000),
  });

  if (!response.ok) throw new Error('The original is unavailable.');

  const disposition = response.headers.get('Content-Disposition') ?? '';

  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];

  const plain = /(?:^|;)\s*filename=(?:"((?:[^"\\]|\\.)*)"|([^;]+))/i.exec(disposition);

  const filename = encoded ? decodeURIComponent(encoded) : (plain?.[1]?.replace(/\\(.)/g, '$1') ?? plain?.[2]?.trim() ?? 'original-document');

  const url = URL.createObjectURL(await response.blob());

  const link = document.createElement('a');

  link.href = url;

  link.download = filename;

  link.click();

  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
