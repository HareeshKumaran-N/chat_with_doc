'use client';

import { useAuth } from '@clerk/nextjs';
import type { documentSummarySchema } from '@virallens/shared/api';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { z } from 'zod';
import { Button } from '@/components/ui/button';
import { deleteDocument, DocumentRequestError, getDocument, listDocuments, replaceDocument, retryDocument, uploadDocument } from '@/lib/api';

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

const inputStyle = 'mt-1.5 w-full rounded-xl border border-border bg-background px-3 py-2 text-base text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:text-sm';

function mergeDocuments(previous: DocumentSummary[], updates: DocumentSummary[]) {
  const rows = new Map(previous.map((document) => [document.documentId, document]));

  for (const document of updates) {
    const current = rows.get(document.documentId);

    if (!current || document.updatedAt >= current.updatedAt) rows.set(document.documentId, document);
  }

  return [...rows.values()].sort((a, b) => b.documentId.localeCompare(a.documentId));
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof DocumentRequestError ? error.message : fallback;
}

export function DocumentWorkspace() {
  const { getToken, userId } = useAuth();

  if (!userId) return null;

  return <Documents key={userId} getToken={getToken} />;
}

function Documents({ getToken }: { getToken: () => Promise<string | null> }) {
  const [rows, setRows] = useState<DocumentSummary[]>([]);

  const [cursor, setCursor] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);

  const [uploading, setUploading] = useState(false);

  const [retrying, setRetrying] = useState<string | null>(null);

  const [uploadError, setUploadError] = useState('');

  const [listError, setListError] = useState('');

  const [notice, setNotice] = useState('');

  const uploadKey = useRef<string | undefined>(undefined);

  const removedDocuments = useRef(new Set<string>());

  const activeVersions = useRef(new Map<string, string>());

  const actionDialog = useRef<HTMLDialogElement>(null);

  const replacementKey = useRef<string | undefined>(undefined);

  const [action, setAction] = useState<{ kind: 'replace' | 'delete'; document: DocumentSummary }>();

  const [actionError, setActionError] = useState('');

  const [actionBusy, setActionBusy] = useState(false);

  const [libraryNotice, setLibraryNotice] = useState('');

  const pending = rows.filter((row) => ['UPLOADING', 'STORED', 'QUEUED', 'PROCESSING', 'AWAITING_INDEX', 'WAITING_CAPACITY'].includes(row.status) ||
    row.failure === 'ENQUEUE_FAILED')
    .map((row) => row.documentId).join(',');

  useEffect(() => {
    const next = new Map(rows.flatMap(({ documentId, activeVersionId }) => activeVersionId ? [[documentId, activeVersionId]] : []));

    const switched = [...next].some(([id, version]) => activeVersions.current.has(id) && activeVersions.current.get(id) !== version);

    activeVersions.current = next;

    if (switched) window.dispatchEvent(new Event('virallens:document-access-changed'));
  }, [rows]);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      try {
        const token = await getToken();

        if (!token) throw new Error('Missing session');

        const result = await listDocuments(token);

        if (cancelled) return;

        setRows((value) => mergeDocuments(value, result.documents));

        setCursor(result.nextCursor);

        setListError('');
      } catch (error) {
        if (!cancelled) setListError(errorMessage(error, 'Could not load your documents.'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void load();

    return () => {
      cancelled = true;
    };
  }, [getToken]);

  useEffect(() => {
    if (!pending) return;

    const controller = new AbortController();

    let running = false;

    const timer = window.setInterval(async () => {
      if (running) return;

      running = true;

      try {
        const token = await getToken();

        if (!token || controller.signal.aborted) return;

        const ids = pending.split(',');

        // Poll in groups so a large library does not fan out all its requests at once.
        for (let offset = 0; offset < ids.length && !controller.signal.aborted; offset += 5) {
          const group = ids.slice(offset, offset + 5);

          const results = await Promise.allSettled(group.map((id) => getDocument(token, id, controller.signal)));

          if (controller.signal.aborted) break;

          const removed = new Set(group.filter((_id, index) => {
            const result = results[index];

            return result.status === 'rejected' && result.reason instanceof DocumentRequestError && result.reason.code === 'NOT_FOUND';
          }));

          for (const id of removed) removedDocuments.current.add(id);

          setRows((value) => mergeDocuments(value.filter((row) => !removedDocuments.current.has(row.documentId)),
            results.flatMap((result) => result.status === 'fulfilled' && !removedDocuments.current.has(result.value.documentId) ? [result.value] : [])));
        }
      } catch { /* Keep the last known status during a temporary disconnect. */ } finally {
        running = false;
      }
    }, 3000);

    return () => {
      controller.abort();

      window.clearInterval(timer);
    };
  }, [getToken, pending]);

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const form = event.currentTarget;

    const body = new FormData(form);

    const rawTags = String(body.get('tags') ?? '');

    for (const field of ['name', 'description']) {
      if (!String(body.get(field) ?? '').trim()) body.delete(field);
    }

    body.set('tags', JSON.stringify(rawTags.split(',').map((tag) => tag.trim()).filter(Boolean)));

    uploadKey.current ??= crypto.randomUUID();

    setUploading(true);

    setUploadError('');

    setNotice('');

    try {
      const token = await getToken();

      if (!token) throw new Error('Missing session');

      const saved = await uploadDocument(token, body, uploadKey.current);

      setRows((value) => mergeDocuments(value, [saved]));

      setNotice(saved.status === 'FAILED' ? 'File saved. Check the status below.' : 'File uploaded.');

      form.reset();

      uploadKey.current = undefined;
    } catch (error) {
      setUploadError(errorMessage(error, 'Could not confirm your upload. Retry to check the same upload.'));
    } finally {
      setUploading(false);
    }
  }

  async function retry(document: DocumentSummary) {
    setRetrying(document.documentId);

    setListError('');

    try {
      const token = await getToken();

      if (!token) throw new Error('Missing session');

      const restarted = await retryDocument(token, document.documentId, document.versionId);

      setRows((value) => mergeDocuments(value, [restarted]));
    } catch (error) {
      setListError(errorMessage(error, 'Could not retry the document.'));
    } finally {
      setRetrying(null);
    }
  }

  async function loadMore(cursorValue?: string) {
    setLoading(true);

    setListError('');

    try {
      const token = await getToken();

      if (!token) throw new Error('Missing session');

      const result = await listDocuments(token, cursorValue);

      setRows((value) => mergeDocuments(value, result.documents.filter((row) => !removedDocuments.current.has(row.documentId))));

      setCursor(result.nextCursor);
    } catch (error) {
      setListError(errorMessage(error, 'Could not load your documents.'));
    } finally {
      setLoading(false);
    }
  }

  function openAction(kind: 'replace' | 'delete', document: DocumentSummary) {
    setAction({ kind, document });

    setActionError('');

    setNotice('');

    replacementKey.current = undefined;

  }

  useEffect(() => {
    if (action && !actionDialog.current?.open) actionDialog.current?.showModal();
  }, [action]);

  async function confirmAction(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!action || actionBusy) return;

    const form = event.currentTarget;

    const body = new FormData(form);

    setActionBusy(true);

    setActionError('');

    try {
      const token = await getToken();

      if (!token) throw new Error('Missing session');

      const id = action.document.documentId;

      if (action.kind === 'replace') {
        replacementKey.current ??= crypto.randomUUID();

        const saved = await replaceDocument(token, id, body, replacementKey.current);

        setRows((value) => mergeDocuments(value, [saved]));

        setLibraryNotice('Replacement uploaded. The current version stays available until the new one is ready.');
      } else {
        const deleted = await deleteDocument(token, id);

        removedDocuments.current.add(id);

        setRows((value) => value.filter((row) => row.documentId !== id));

        setLibraryNotice(deleted.lifecycle === 'DELETED'
          ? 'Document deleted.' : 'Document removed from your library. File cleanup continues in the background.');

        window.dispatchEvent(new Event('virallens:document-access-changed'));
      }

      form.reset();

      actionDialog.current?.close();
    } catch (error) {
      setActionError(errorMessage(error, 'Could not confirm the change. Try again.'));
    } finally {
      setActionBusy(false);
    }
  }

  return (
    <section aria-labelledby="documents-heading" className="workspace-panel min-w-0">
      <header className="flex items-start justify-between gap-3 border-b border-border px-5 py-5">
        <div>
          <h2 id="documents-heading" className="text-lg font-semibold tracking-[-.025em]">Documents</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">PDF, TXT, and Markdown</p>
        </div>
      </header>
      <div className="border-b border-border bg-[#f8faff] px-5 py-4">
        <form className="space-y-3" onSubmit={upload} onChange={() => {
          uploadKey.current = undefined;
        }}>
          <fieldset className="space-y-3" disabled={uploading}>
            <label className="block text-sm font-medium">Add a file
              <input className={`${inputStyle} min-w-0 bg-white file:mr-2 file:cursor-pointer file:border-0 file:bg-transparent file:font-semibold file:text-primary`} type="file" name="file" accept=".pdf,.txt,.md,.markdown" required />
            </label>
            <details className="text-sm">
              <summary className="cursor-pointer font-medium text-muted-foreground focus-visible:outline-primary">Optional document details</summary>
              <div className="mt-3 space-y-3">
                <label className="block text-sm font-medium">Name
                  <input className={inputStyle} name="name" maxLength={120} />
                </label>
                <label className="block text-sm font-medium">Description
                  <textarea className={inputStyle} name="description" maxLength={1000} rows={2} />
                </label>
                <label className="block text-sm font-medium">Tags <span className="font-normal text-muted-foreground">(comma separated)</span>
                  <input className={inputStyle} name="tags" maxLength={350} />
                </label>
              </div>
            </details>
            <Button type="submit" className="w-full">{uploading ? 'Uploading…' : 'Upload document'}</Button>
          </fieldset>
          {uploadError && <p role="alert" className="text-sm text-red-800">{uploadError}</p>}
          {(uploading || notice) && <p role="status" className="text-sm text-muted-foreground">{uploading ? 'Sending your file to private storage.' : notice}</p>}
        </form>
      </div>
      <div className="px-5 py-4">
        {libraryNotice && <p role="status" className="mb-2 text-sm text-muted-foreground">{libraryNotice}</p>}
        {listError && <p role="alert" className="mt-3 text-sm text-red-800">{listError}</p>}
        {loading && !rows.length && <p role="status" className="mt-3 text-sm text-foreground/75">Loading documents…</p>}
        {!loading && !rows.length && !listError && (
          <div className="flex items-center gap-3 py-2">
            <span className="document-symbol" aria-hidden="true">FILE</span>
            <p className="text-sm text-muted-foreground">Your uploaded documents will appear here.</p>
          </div>
        )}
        <ul className="divide-y divide-border">
          {rows.map((document) => (
            <li key={document.documentId} className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 py-3">
              <span className="document-symbol" aria-hidden="true">{document.originalFilename.split('.').at(-1)?.slice(0, 3).toUpperCase() ?? 'FILE'}</span>
              <div className="min-w-0">
                <h3 className="wrap-anywhere text-sm font-semibold">{document.name}</h3>
                {document.name !== document.originalFilename && <p className="wrap-anywhere text-xs text-muted-foreground">{document.originalFilename}</p>}
                <p className={`mt-1 text-xs font-medium ${document.status === 'READY' ? 'text-[#167049]' : 'text-muted-foreground'}`} role="status">
                  {document.status === 'PROCESSING' && document.stage ? stageText[document.stage] : statusText[document.status]}
                  {document.status === 'WAITING_CAPACITY' && document.retryAt &&
                    ` · Next attempt after ${new Date(document.retryAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`}
                </p>
                {document.activeVersionId && document.activeVersionId !== document.versionId && (
                  <p className="mt-1 text-xs text-muted-foreground">The previous version is still available.</p>
                )}
                {document.failure && <p className="text-sm text-red-800">{failures[document.failure]}</p>}
                <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1">
                  {document.retryable && (
                    <button type="button" className="min-h-8 text-xs font-semibold text-primary hover:underline disabled:opacity-50" disabled={retrying !== null} onClick={() => void retry(document)}>
                      {retrying === document.documentId ? 'Retrying…' : 'Retry'}
                    </button>
                  )}
                  {document.activeVersionId && (document.status === 'READY' || (document.status === 'FAILED' && document.failure !== 'ENQUEUE_FAILED')) && (
                    <button type="button" className="min-h-8 text-xs font-semibold text-primary hover:underline" onClick={() => openAction('replace', document)}>Replace</button>
                  )}
                  <button type="button" className="min-h-8 text-xs font-semibold text-destructive hover:underline" onClick={() => openAction('delete', document)}>Delete</button>
                </div>
              </div>
            </li>
          ))}
        </ul>
        {cursor && <Button type="button" variant="outline" disabled={loading} onClick={() => void loadMore(cursor)}>Load more</Button>}
        {listError && !rows.length && <Button type="button" variant="outline" disabled={loading} onClick={() => void loadMore()}>Reload documents</Button>}
      </div>
      <dialog ref={actionDialog} aria-labelledby="document-action-heading"
        className="workspace-panel m-auto w-[calc(100%-2rem)] max-w-md p-5 text-foreground sm:p-6"
        onCancel={(event) => {
          if (actionBusy) event.preventDefault();
        }}
        onClose={() => setAction(undefined)}>
        {action && (
          <form onSubmit={confirmAction} className="space-y-4" onChange={() => {
            replacementKey.current = undefined;
          }}>
            <div>
              <h2 id="document-action-heading" className="text-xl font-semibold">{action.kind === 'delete' ? 'Delete document?' : 'Replace document'}</h2>
              <p className="mt-1 wrap-anywhere text-sm font-medium">{action.document.name}</p>
            </div>
            <p className="text-sm text-muted-foreground">
              {action.kind === 'delete' ? 'This removes the document from search and disables downloads. Answers that cite it will become unavailable.' :
                'The current version stays searchable until the replacement is ready.'}
            </p>
            {action.kind === 'replace' && <label className="block text-sm font-medium">Replacement file
              <input className={inputStyle} type="file" name="file" accept=".pdf,.txt,.md,.markdown" disabled={actionBusy} required />
            </label>}
            {actionError && <p role="alert" className="text-sm text-destructive">{actionError}</p>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" disabled={actionBusy} onClick={() => actionDialog.current?.close()}>Cancel</Button>
              <Button type="submit" variant={action.kind === 'delete' ? 'danger' : 'default'} disabled={actionBusy}>
                {actionBusy ? 'Working…' : action.kind === 'delete' ? 'Delete document' : 'Upload replacement'}
              </Button>
            </div>
          </form>
        )}
      </dialog>
    </section>
  );
}
