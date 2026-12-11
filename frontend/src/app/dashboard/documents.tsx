'use client';

import { useAuth } from '@clerk/nextjs';
import type { documentSummarySchema } from '@virallens/shared/api';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { z } from 'zod';
import { Button } from '@/components/ui/button';
import { DocumentRequestError, getDocument, listDocuments, retryDocument, uploadDocument } from '@/lib/api';

type DocumentSummary = z.infer<typeof documentSummarySchema>;

const statusText: Record<DocumentSummary['status'], string> = {
  UPLOADING: 'Uploading', STORED: 'Stored · waiting to queue', QUEUED: 'Queued',
  PROCESSING: 'Verifying file', AWAITING_INDEX: 'Awaiting indexing', READY: 'Ready',
  WAITING_CAPACITY: 'Waiting for provider capacity',
  FAILED: 'Failed', SUPERSEDED: 'Superseded', CANCELLED: 'Cancelled',
};

const failures: Record<NonNullable<DocumentSummary['failure']>, string> = {
  ENQUEUE_FAILED: 'The file was saved but could not be queued.',
  VERIFY_UNAVAILABLE: 'The worker could not read the stored file.',
  ORIGINAL_MISSING: 'The stored file is missing. Upload the original again.',
  INTEGRITY_MISMATCH: 'The stored file failed verification. Upload the original again.',
  EXTRACTION_FAILED: 'The worker could not extract the document.',
  INDEX_UNAVAILABLE: 'Search indexing could not be confirmed.',
  NO_READABLE_CONTENT: 'The worker could not find readable evidence on every required page or in the file.',
  INDEX_TOO_LARGE: 'The document exceeds the supported extraction or indexing size.',
  PROVIDER_QUOTA: 'The provider quota was exhausted. Retry after quota is restored.',
  PROVIDER_BUSY: 'The provider stayed busy. Retry to resume processing.',
};

const stageText = { verifying: 'Verifying file', extracting: 'Extracting evidence', indexing: 'Indexing evidence' };

const inputStyle = 'w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary';

function mergeDocuments(previous: DocumentSummary[], updates: DocumentSummary[])
{
  const rows = new Map(previous.map((document) => [document.documentId, document]));

  for (const document of updates)
  {
    const current = rows.get(document.documentId);

    if (!current || document.updatedAt >= current.updatedAt) rows.set(document.documentId, document);
  }

  return [...rows.values()].sort((a, b) => b.documentId.localeCompare(a.documentId));
}

function errorMessage(error: unknown, fallback: string)
{
  return error instanceof DocumentRequestError ? error.message : fallback;
}

export function DocumentWorkspace()
{
  const { getToken, userId } = useAuth();

  if (!userId) return null;

  return <Documents key={userId} getToken={getToken} />;
}

function Documents({ getToken }: { getToken: () => Promise<string | null> })
{
  const [rows, setRows] = useState<DocumentSummary[]>([]);

  const [cursor, setCursor] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);

  const [uploading, setUploading] = useState(false);

  const [retrying, setRetrying] = useState<string | null>(null);

  const [uploadError, setUploadError] = useState('');

  const [listError, setListError] = useState('');

  const [notice, setNotice] = useState('');

  const uploadKey = useRef<string | undefined>(undefined);

  const pending = rows.filter((row) => ['UPLOADING', 'STORED', 'QUEUED', 'PROCESSING', 'AWAITING_INDEX', 'WAITING_CAPACITY'].includes(row.status) ||
    row.failure === 'ENQUEUE_FAILED')
    .map((row) => row.documentId).join(',');

  useEffect(() =>
  {
    let cancelled = false;

    async function load()
    {
      try
      {
        const token = await getToken();

        if (!token) throw new Error('Missing session');

        const result = await listDocuments(token);

        if (cancelled) return;

        setRows((value) => mergeDocuments(value, result.documents));

        setCursor(result.nextCursor);

        setListError('');
      }
      catch (error)
      {
        if (!cancelled) setListError(errorMessage(error, 'Could not load your documents.'));
      }
      finally
      {
        if (!cancelled) setLoading(false);
      }
    }

    void load();

    return () =>
    {
      cancelled = true;
    };
  }, [getToken]);

  useEffect(() =>
  {
    if (!pending) return;

    const controller = new AbortController();

    let running = false;

    const timer = window.setInterval(async () =>
    {
      if (running) return;

      running = true;

      try
      {
        const token = await getToken();

        if (!token || controller.signal.aborted) return;

        const ids = pending.split(',');

        // Poll in groups so a large library does not fan out all its requests at once.
        for (let offset = 0; offset < ids.length && !controller.signal.aborted; offset += 5)
        {
          const group = ids.slice(offset, offset + 5);

          const results = await Promise.allSettled(group.map((id) => getDocument(token, id, controller.signal)));

          if (controller.signal.aborted) break;

          const removed = new Set(group.filter((_id, index) =>
          {
            const result = results[index];

            return result.status === 'rejected' && result.reason instanceof DocumentRequestError && result.reason.code === 'NOT_FOUND';
          }));

          setRows((value) => mergeDocuments(value.filter((row) => !removed.has(row.documentId)),
            results.flatMap((result) => result.status === 'fulfilled' ? [result.value] : [])));
        }
      }
      catch
      { /* Keep the last known status during a temporary disconnect. */ }
      finally
      {
        running = false;
      }
    }, 3000);

    return () =>
    {
      controller.abort();

      window.clearInterval(timer);
    };
  }, [getToken, pending]);

  async function upload(event: FormEvent<HTMLFormElement>)
  {
    event.preventDefault();

    const form = event.currentTarget;

    const body = new FormData(form);

    const rawTags = String(body.get('tags') ?? '');

    for (const field of ['name', 'description'])
    {
      if (!String(body.get(field) ?? '').trim()) body.delete(field);
    }

    body.set('tags', JSON.stringify(rawTags.split(',').map((tag) => tag.trim()).filter(Boolean)));

    uploadKey.current ??= crypto.randomUUID();

    setUploading(true);

    setUploadError('');

    setNotice('');

    try
    {
      const token = await getToken();

      if (!token) throw new Error('Missing session');

      const saved = await uploadDocument(token, body, uploadKey.current);

      setRows((value) => mergeDocuments(value, [saved]));

      setNotice(saved.status === 'FAILED' ? 'File saved. Check the status below.' : 'File uploaded.');

      form.reset();

      uploadKey.current = undefined;
    }
    catch (error)
    {
      setUploadError(errorMessage(error, 'Could not confirm your upload. Retry to check the same upload.'));
    }
    finally
    {
      setUploading(false);
    }
  }

  async function retry(document: DocumentSummary)
  {
    setRetrying(document.documentId);

    setListError('');

    try
    {
      const token = await getToken();

      if (!token) throw new Error('Missing session');

      const restarted = await retryDocument(token, document.documentId, document.versionId);

      setRows((value) => mergeDocuments(value, [restarted]));
    }
    catch (error)
    {
      setListError(errorMessage(error, 'Could not retry the document.'));
    }
    finally
    {
      setRetrying(null);
    }
  }

  async function loadMore(cursorValue?: string)
  {
    setLoading(true);

    setListError('');

    try
    {
      const token = await getToken();

      if (!token) throw new Error('Missing session');

      const result = await listDocuments(token, cursorValue);

      setRows((value) => mergeDocuments(value, result.documents));

      setCursor(result.nextCursor);
    }
    catch (error)
    {
      setListError(errorMessage(error, 'Could not load your documents.'));
    }
    finally
    {
      setLoading(false);
    }
  }

  return (
    <div className="mt-8 grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)]">
      <section className="self-start rounded-xl border border-border bg-white p-6">
        <h2 className="text-lg font-semibold">Upload a document</h2>
        <form className="mt-4 space-y-4" onSubmit={upload} onChange={() =>
        {
          uploadKey.current = undefined;
        }}>
          <fieldset className="space-y-4" disabled={uploading}>
            <label className="block text-sm font-medium">File
              <input className={inputStyle} type="file" name="file" accept=".pdf,.txt,.md,.markdown" required />
            </label>
            <label className="block text-sm font-medium">Name <span className="font-normal text-foreground/65">(optional)</span>
              <input className={inputStyle} name="name" maxLength={120} />
            </label>
            <label className="block text-sm font-medium">Description <span className="font-normal text-foreground/65">(optional)</span>
              <textarea className={inputStyle} name="description" maxLength={1000} rows={2} />
            </label>
            <label className="block text-sm font-medium">Tags <span className="font-normal text-foreground/65">(optional, comma separated)</span>
              <input className={inputStyle} name="tags" maxLength={350} />
            </label>
            <Button type="submit">{uploading ? 'Uploading…' : 'Upload document'}</Button>
          </fieldset>
          {uploadError && <p role="alert" className="text-sm text-red-800">{uploadError}</p>}
          <p role="status" className="text-sm text-foreground/75">{uploading ? 'Sending your file to private storage.' : notice}</p>
        </form>
      </section>
      <section aria-labelledby="documents-heading" className="self-start rounded-xl border border-border bg-white p-6">
        <h2 id="documents-heading" className="text-lg font-semibold">Your documents</h2>
        {listError && <p role="alert" className="mt-3 text-sm text-red-800">{listError}</p>}
        {loading && !rows.length && <p role="status" className="mt-3 text-sm text-foreground/75">Loading documents…</p>}
        {!loading && !rows.length && !listError && <p className="mt-3 text-sm text-foreground/75">Your uploads will appear here.</p>}
        <ul className="mt-3 divide-y divide-border">
          {rows.map((document) => (
            <li key={document.documentId} className="flex flex-wrap items-start justify-between gap-3 py-4">
              <div className="min-w-0">
                <h3 className="break-words font-semibold">{document.name}</h3>
                <p className="break-words text-sm text-foreground/70">{document.originalFilename}</p>
                <p className="mt-1 text-sm font-medium" role="status">
                  {document.status === 'PROCESSING' && document.stage ? stageText[document.stage] : statusText[document.status]}
                  {document.status === 'WAITING_CAPACITY' && document.retryAt &&
                    ` · Next attempt after ${new Date(document.retryAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`}
                </p>
                {document.failure && <p className="text-sm text-red-800">{failures[document.failure]}</p>}
              </div>
              {document.retryable && (
                <Button type="button" variant="outline" disabled={retrying !== null} onClick={() => void retry(document)}>
                  {retrying === document.documentId ? 'Retrying…' : 'Retry'}
                </Button>
              )}
            </li>
          ))}
        </ul>
        {cursor && <Button type="button" variant="outline" disabled={loading} onClick={() => void loadMore(cursor)}>Load more</Button>}
        {listError && !rows.length && <Button type="button" variant="outline" disabled={loading} onClick={() => void loadMore()}>Reload documents</Button>}
      </section>
    </div>
  );
}
