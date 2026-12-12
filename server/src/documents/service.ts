import { randomUUID } from 'node:crypto';
import { MongoServerError, ObjectId } from 'mongodb';
import type { Db, MongoClient } from 'mongodb';
import { documentSummarySchema } from '@virallens/shared/api';
import type { DocumentRecord, VersionRecord } from '../db/models.ts';
import { ApiError } from '../http-errors.ts';
import { CapacityDelay, IngestionError } from '../knowledge/errors.ts';
import type { Ingest } from '../knowledge/ingest.ts';
import { documentJobId, verificationAttempts } from './queue.ts';
import type { DocumentFailure, DocumentJob, DocumentQueue } from './queue.ts';
import type { OriginalStorage } from './storage.ts';
import type { ValidatedUpload } from './validate.ts';

const pendingStates: VersionRecord['status'][] = ['STORED', 'QUEUED', 'PROCESSING', 'WAITING_CAPACITY'];

const restartableFailures: DocumentFailure[] = [
  'ENQUEUE_FAILED', 'VERIFY_UNAVAILABLE', 'EXTRACTION_FAILED', 'INDEX_UNAVAILABLE', 'PROVIDER_BUSY', 'PROVIDER_QUOTA',
];

const schedule = () => new Date(Date.now() + 60_000);

const newLease = () => ({ token: randomUUID(), until: new Date(Date.now() + 120_000) });

function notFound(): never {
  throw new ApiError(404, 'NOT_FOUND', 'Document not found.');
}

function payloadFor(version: VersionRecord) {
  return { documentId: version.documentId.toHexString(), versionId: version._id.toHexString() };
}

function versionFilter(version: VersionRecord) {
  return { _id: version._id, documentId: version.documentId, userId: version.userId, generation: version.generation ?? 0 };
}

function canRetry(version: VersionRecord) {
  return Boolean(version.objectVersionId && (version.status === 'STORED' ||
    (version.status === 'FAILED' && version.failure && restartableFailures.includes(version.failure))));
}

function summary(document: DocumentRecord, version: VersionRecord) {
  return documentSummarySchema.parse({
    ...payloadFor(version), name: document.name, description: document.description ?? undefined, tags: document.tags,
    originalFilename: version.originalFilename, byteSize: version.byteSize, pageCount: version.pageCount ?? undefined,
    activeVersionId: document.activeVersionId?.toHexString(), status: version.status,
    stage: version.stage, retryAt: version.retryAt?.toISOString(),
    failure: version.failure, retryable: canRetry(version), updatedAt: version.updatedAt.toISOString(),
  });
}

export function createDocumentsService({ client, db, storage, queue, maxDocuments }: {
  client: MongoClient; db: Db; storage: OriginalStorage; queue: DocumentQueue; maxDocuments: number;
}) {
  const documents = db.collection<DocumentRecord>('documents');

  const versions = db.collection<VersionRecord>('document_versions');

  const quotas = db.collection<{ _id: string; count: number }>('document_quotas');

  const deadLetters = db.collection<{ _id: string; payload: DocumentJob; failure: DocumentFailure; dueAt: Date }>('document_dead_letters');

  async function ownedVersion(document: DocumentRecord, versionId = document.pendingVersionId ?? document.activeVersionId) {
    if (!versionId) return notFound();

    const version = await versions.findOne({ _id: versionId, documentId: document._id, userId: document.userId });

    return version ?? notFound();
  }

  async function ownedDocument(userId: string, documentId: string) {
    const document = await documents.findOne({ _id: new ObjectId(documentId), userId, lifecycle: 'ACTIVE' });

    return document ?? notFound();
  }

  async function reserve(userId: string, uploadKey: string, input: ValidatedUpload) {
    const now = new Date();

    const documentId = new ObjectId();

    const versionId = new ObjectId();

    const uploadLease = newLease();

    const document: DocumentRecord = {
      _id: documentId, userId, name: input.name, tags: input.tags,
      ...(input.description === undefined ? {} : { description: input.description }),
      uploadKey, uploadFingerprint: input.fingerprint, lifecycle: 'ACTIVE', pendingVersionId: versionId,
      createdAt: now, updatedAt: now,
    };

    const version: VersionRecord = {
      _id: versionId, userId, documentId, versionNumber: 1,
      objectKey: `users/${userId}/documents/${documentId}/${versionId}.${input.extension}`,
      originalFilename: input.originalFilename, mimeType: input.mimeType, byteSize: input.bytes.length,
      ...(input.pageCount === undefined ? {} : { pageCount: input.pageCount }),
      sha256: input.sha256, status: 'UPLOADING', attempts: 0, generation: 0,
      uploadLease, nextReconcileAt: uploadLease.until, createdAt: now, updatedAt: now,
    };

    for (let attempt = 0; ; attempt += 1) {
      try {
        return await client.withSession((session) => session.withTransaction(async () => {
          const existing = await documents.findOne({ userId, uploadKey }, { session });

          if (existing) return { document: existing, newVersion: null };

          await quotas.updateOne({ _id: userId }, { $setOnInsert: { count: 0 } }, { upsert: true, session });

          const quota = await quotas.updateOne({ _id: userId, count: { $lt: maxDocuments } }, { $inc: { count: 1 } }, { session });

          if (!quota.matchedCount) throw new ApiError(409, 'DOCUMENT_LIMIT', `You can store up to ${maxDocuments} documents.`);

          await documents.insertOne(document, { session });

          await versions.insertOne(version, { session });

          return { document, newVersion: version };
        }));
      } catch (error) {
        if (!(error instanceof MongoServerError && error.code === 11000 && attempt < 3)) throw error;
      }
    }
  }

  async function markStored(version: VersionRecord, objectVersionId: string) {
    return versions.findOneAndUpdate({
      ...versionFilter(version), status: 'UPLOADING', 'uploadLease.token': version.uploadLease?.token,
    }, {
      $set: { status: 'STORED', objectVersionId, updatedAt: new Date(), nextReconcileAt: schedule() },
      $unset: { uploadLease: '' },
    }, { returnDocument: 'after' });
  }

  async function enqueue(version: VersionRecord) {
    const filter = {
      ...versionFilter(version),
      $or: [{ status: 'STORED' as const }, { status: 'FAILED' as const, failure: 'ENQUEUE_FAILED' as const }],
    };

    const jobId = documentJobId(version._id.toHexString(), version.generation ?? 0);

    if (!(await versions.updateOne(filter, { $max: { queueWriteUntil: schedule() } })).matchedCount) return;

    try {
      await queue.enqueue(payloadFor(version), jobId);
    } catch {
      await versions.updateOne(filter, {
        $set: { status: 'FAILED', failure: 'ENQUEUE_FAILED', updatedAt: new Date(), nextReconcileAt: schedule() },
      });

      return;
    }

    await versions.updateOne(filter, {
      $set: { status: 'QUEUED', updatedAt: new Date(), nextReconcileAt: schedule() },
      $unset: { failure: '' },
    });
  }

  async function acquireUploadLease(version: VersionRecord) {
    const uploadLease = newLease();

    return versions.findOneAndUpdate({
      ...versionFilter(version), status: 'UPLOADING', 'uploadLease.until': { $lte: new Date() },
    }, {
      $set: { uploadLease, nextReconcileAt: uploadLease.until },
    }, { returnDocument: 'after' });
  }

  async function upload(userId: string, key: string, input: ValidatedUpload) {
    const { document, newVersion } = await reserve(userId, key, input);

    if (document.lifecycle !== 'ACTIVE') throw new ApiError(409, 'CONFLICT', 'This upload key belongs to a deleted document.');

    if (document.uploadFingerprint !== input.fingerprint) throw new ApiError(409, 'CONFLICT', 'This upload key belongs to a different request.');

    const version = newVersion ?? await versions.findOne({ userId, documentId: document._id, versionNumber: 1 }) ?? notFound();

    return storeUpload(document, version, Boolean(newVersion), input);
  }

  async function replace(userId: string, documentId: string, key: string, input: ValidatedUpload) {
    const scope = { _id: new ObjectId(documentId), userId, lifecycle: 'ACTIVE' as const };

    const { document, version, isNew } = await client.withSession((session) => session.withTransaction(async () => {
      const document = await documents.findOne(scope, { session }) ?? notFound();

      const versionScope = { documentId: document._id, userId };

      const previous = await versions.findOne({ ...versionScope, replacementKey: key }, { session });

      if (previous) {
        if (previous.replacementFingerprint !== input.fingerprint) throw new ApiError(409, 'CONFLICT', 'This replacement key belongs to a different request.');

        return { document, version: previous, isNew: false };
      }

      if (!document.activeVersionId) throw new ApiError(409, 'CONFLICT', 'Wait until the original version is ready before replacing it.');

      if (document.pendingVersionId) {
        const pending = await versions.findOne({ ...versionScope, _id: document.pendingVersionId }, { session });

        if (pending?.status !== 'FAILED' || pending.failure === 'ENQUEUE_FAILED') {
          throw new ApiError(409, 'CONFLICT', 'A replacement is already in progress.');
        }

        await versions.updateOne({ ...versionScope, _id: pending._id, status: 'FAILED' }, {
          $set: { status: 'SUPERSEDED', updatedAt: new Date(), purgeAfter: new Date() }, $unset: { nextReconcileAt: '', failure: '' },
        }, { session });
      }

      const latest = await versions.findOne(versionScope, { session, sort: { versionNumber: -1 } });

      const now = new Date();

      const _id = new ObjectId();

      const uploadLease = newLease();

      const version: VersionRecord = {
        ...versionScope, _id, versionNumber: (latest?.versionNumber ?? 0) + 1,
        replacementKey: key, replacementFingerprint: input.fingerprint,
        objectKey: `users/${userId}/documents/${document._id}/${_id}.${input.extension}`,
        originalFilename: input.originalFilename, mimeType: input.mimeType, byteSize: input.bytes.length,
        ...(input.pageCount === undefined ? {} : { pageCount: input.pageCount }),
        sha256: input.sha256, status: 'UPLOADING', attempts: 0, generation: 0,
        uploadLease, nextReconcileAt: uploadLease.until, createdAt: now, updatedAt: now,
      };

      await documents.updateOne(scope, { $set: { pendingVersionId: _id, updatedAt: now } }, { session });

      await versions.insertOne(version, { session });

      return { document, version, isNew: true };
    }));

    return storeUpload(document, version, isNew, input);
  }

  async function storeUpload(document: DocumentRecord, version: VersionRecord, isNew: boolean, input: ValidatedUpload) {

    if (version.status !== 'UPLOADING') return summary(document, version);

    const claimed = isNew ? version : await acquireUploadLease(version);

    if (!claimed) throw new ApiError(409, 'UPLOAD_IN_PROGRESS', 'This upload is still being handled. Retry with the same file shortly.');

    let objectVersionId: string;

    try {
      const existing = !isNew ? await storage.head(claimed) : null;

      if (existing) {
        objectVersionId = existing;
      } else {
        const canWrite = await versions.updateOne({
          ...versionFilter(claimed), status: 'UPLOADING', 'uploadLease.token': claimed.uploadLease?.token,
          'uploadLease.until': { $gt: new Date() },
        }, { $set: { 'uploadLease.until': new Date(Date.now() + 120_000) } });

        if (!canWrite.matchedCount) throw new ApiError(409, 'UPLOAD_IN_PROGRESS', 'This upload lease is no longer available.');

        objectVersionId = await storage.put(claimed, input.bytes, input.mimeType);
      }
    } catch (error) {
      if (error instanceof ApiError) throw error;

      throw new ApiError(503, 'STORAGE_UNAVAILABLE', 'Storage did not confirm the upload. Retry with the same file.');
    }

    const stored = await markStored(claimed, objectVersionId);

    if (stored) await enqueue(stored);

    const current = await ownedDocument(document.userId, document._id.toHexString());

    const latest = await ownedVersion(current, version._id);

    if (latest.status === 'UPLOADING') throw new ApiError(409, 'UPLOAD_IN_PROGRESS', 'This upload is still being handled.');

    return summary(current, latest);
  }

  async function list(userId: string, { cursor, limit }: { cursor?: string; limit: number }) {
    const records = await documents.find({
      userId, lifecycle: 'ACTIVE',
      ...(cursor ? { _id: { $lt: new ObjectId(cursor) } } : {}),
    }).sort({ _id: -1 }).limit(limit + 1).toArray();

    const page = records.slice(0, limit);

    const ids = page.flatMap((document) => document.pendingVersionId ?? document.activeVersionId ?? []);

    const documentVersions = await versions.find({ userId, _id: { $in: ids } }).toArray();

    const byId = new Map(documentVersions.map((version) => [version._id.toHexString(), version]));

    return {
      documents: page.flatMap((document) => {
        const id = document.pendingVersionId ?? document.activeVersionId;

        const version = id && byId.get(id.toHexString());

        return version?.documentId.equals(document._id) ? [summary(document, version)] : [];
      }),
      nextCursor: records.length > limit ? page.at(-1)!._id.toHexString() : null,
    };
  }

  async function detail(userId: string, documentId: string) {
    const document = await ownedDocument(userId, documentId);

    return summary(document, await ownedVersion(document));
  }

  async function requestDeletion(userId: string, documentId: string) {
    const scope = { _id: new ObjectId(documentId), userId };

    return client.withSession((session) => session.withTransaction(async () => {
      const document = await documents.findOne(scope, { session }) ?? notFound();

      if (document.lifecycle !== 'ACTIVE') return { documentId, lifecycle: document.lifecycle };

      const now = new Date();

      await documents.updateOne(scope, {
        $set: { lifecycle: 'DELETING', deletionRequestedAt: now, deleteCheckAt: now, updatedAt: now },
        $unset: { activeVersionId: '', pendingVersionId: '' },
      }, { session });

      await versions.updateMany({ userId, documentId: scope._id, purgedAt: { $exists: false } }, {
        $set: { status: 'CANCELLED', purgeAfter: now, updatedAt: now },
        $unset: { nextReconcileAt: '', processingToken: '', retryAt: '', failure: '', stage: '' },
      }, { session });

      await quotas.updateOne({ _id: userId, count: { $gt: 0 } }, { $inc: { count: -1 } }, { session });

      return { documentId, lifecycle: 'DELETING' as const };
    }));
  }

  async function retry(userId: string, documentId: string, versionId: string) {
    const document = await ownedDocument(userId, documentId);

    const version = await ownedVersion(document, new ObjectId(versionId));

    if (!document.pendingVersionId?.equals(version._id)) {
      throw new ApiError(409, 'CONFLICT', 'Only the current pending version can be retried.');
    }

    if (version.status === 'STORED' || version.failure === 'ENQUEUE_FAILED') {
      await enqueue(version);
    } else if (version.status === 'FAILED' && canRetry(version)) {
      const restarted = await versions.findOneAndUpdate({
        ...versionFilter(version), status: 'FAILED', failure: version.failure,
      }, {
        $inc: { generation: 1 },
        $set: { status: 'STORED', attempts: 0, updatedAt: new Date(), nextReconcileAt: schedule() },
        $unset: { failure: '', retryAt: '', throttledSince: '', processingToken: '' },
      }, { returnDocument: 'after' });

      if (restarted) await enqueue(restarted);
    } else if (!['QUEUED', 'PROCESSING', 'AWAITING_INDEX', 'WAITING_CAPACITY'].includes(version.status)) {
      throw new ApiError(409, 'CONFLICT', 'This document version cannot be retried. Upload the original again if needed.');
    }

    return summary(document, await ownedVersion(document, version._id));
  }

  async function terminal(version: VersionRecord, failure: DocumentFailure, attempts: number) {
    await client.withSession((session) => session.withTransaction(async () => {
      const changed = await versions.updateOne({
        ...versionFilter(version), status: { $in: pendingStates },
        ...(version.processingToken ? { processingToken: version.processingToken } : {}),
      }, {
        $set: { status: 'FAILED', failure, attempts, updatedAt: new Date() },
        $unset: { nextReconcileAt: '', retryAt: '', processingToken: '' },
      }, { session });

      if (!changed.matchedCount) return;

      const jobId = documentJobId(version._id.toHexString(), version.generation ?? 0);

      await deadLetters.updateOne({ _id: jobId }, {
        $setOnInsert: { payload: payloadFor(version), failure, dueAt: new Date() },
      }, { upsert: true, session });
    }));
  }

  async function verify(payload: DocumentJob, id: string, attempt: number, ingest?: Ingest) {
    const version = await versions.findOne({
      _id: new ObjectId(payload.versionId), documentId: new ObjectId(payload.documentId),
    });

    if (!version || id !== documentJobId(payload.versionId, version.generation ?? 0)) return;

    const owner = await documents.findOne({
      _id: version.documentId, userId: version.userId, pendingVersionId: version._id, lifecycle: 'ACTIVE',
    });

    if (!owner) return;

    if (version.status === 'WAITING_CAPACITY' && version.retryAt && version.retryAt.getTime() > Date.now()) {
      throw new CapacityDelay(version.retryAt.getTime());
    }

    const claimed = await versions.findOneAndUpdate({
      ...versionFilter(version), objectVersionId: { $type: 'string' },
      $or: [{ status: { $in: pendingStates } }, { status: 'FAILED', failure: 'ENQUEUE_FAILED' }],
    }, {
      $set: { status: 'PROCESSING', attempts: attempt, updatedAt: new Date(), nextReconcileAt: schedule(),
        stage: version.stage ?? 'verifying', processingToken: randomUUID() },
      $unset: { failure: '', retryAt: '' },
    }, { returnDocument: 'after' });

    if (!claimed) return;

    if (ingest) {
      try {
        await ingest(claimed);

        return;
      } catch (error) {
        if (error instanceof CapacityDelay) {
          const filter = { ...versionFilter(claimed), status: 'PROCESSING' as const, processingToken: claimed.processingToken };

          const current = await versions.findOne(filter);

          if (!current) return;

          const since = current.throttledSince ?? new Date();

          if (Date.now() - since.getTime() >= 30 * 60_000) {
            await terminal(claimed, 'PROVIDER_BUSY', attempt);

            return 'PROVIDER_BUSY';
          }

          const until = Math.min(error.until, since.getTime() + 30 * 60_000);

          const changed = await versions.updateOne(filter, { $set: {
            status: 'WAITING_CAPACITY', retryAt: new Date(until), throttledSince: since,
            nextReconcileAt: new Date(until + 60_000), updatedAt: new Date(),
          } });

          if (changed.matchedCount) throw new CapacityDelay(until);

          return;
        }

        const failure = error instanceof IngestionError ? error : new IngestionError('INDEX_UNAVAILABLE', true);

        if (!failure.retryable || attempt >= verificationAttempts) {
          await terminal(claimed, failure.code, attempt);

          return failure.code;
        }

        throw new Error(failure.code);
      }
    }

    let outcome: Awaited<ReturnType<OriginalStorage['verify']>>;

    try {
      outcome = await storage.verify(claimed);
    } catch {
      if (attempt >= verificationAttempts) await terminal(claimed, 'VERIFY_UNAVAILABLE', attempt);

      throw new Error('VERIFY_UNAVAILABLE');
    }

    if (outcome !== 'verified') {
      const failure = outcome === 'missing' ? 'ORIGINAL_MISSING' : 'INTEGRITY_MISMATCH';

      await terminal(claimed, failure, attempt);

      return failure;
    }

    await versions.updateOne({ ...versionFilter(claimed), status: 'PROCESSING', processingToken: claimed.processingToken }, {
      $set: { status: 'AWAITING_INDEX', updatedAt: new Date() },
      $unset: { nextReconcileAt: '', processingToken: '', stage: '' },
    });
  }

  async function recoverUpload(version: VersionRecord) {
    const claimed = await acquireUploadLease(version);

    if (!claimed) return;

    const objectVersionId = await storage.head(claimed);

    if (objectVersionId) {
      const stored = await markStored(claimed, objectVersionId);

      if (stored) await enqueue(stored);

      return;
    }

    await client.withSession((session) => session.withTransaction(async () => {
      const removed = await versions.deleteOne({
        ...versionFilter(claimed), status: 'UPLOADING', 'uploadLease.token': claimed.uploadLease?.token,
      }, { session });

      if (!removed.deletedCount) return;

      if (claimed.replacementKey) {
        await documents.updateOne({ _id: claimed.documentId, userId: claimed.userId, pendingVersionId: claimed._id }, {
          $unset: { pendingVersionId: '' }, $set: { updatedAt: new Date() },
        }, { session });

        return;
      }

      await documents.deleteOne({ _id: claimed.documentId, userId: claimed.userId, pendingVersionId: claimed._id }, { session });

      await quotas.updateOne({ _id: claimed.userId, count: { $gt: 0 } }, { $inc: { count: -1 } }, { session });
    }));
  }

  async function reconcile(advanceVerified = false) {
    if (advanceVerified) {
      const verified = await versions.find({ status: 'AWAITING_INDEX' }).sort({ _id: 1 }).limit(20).toArray();

      for (const row of verified) {
        const owner = await documents.findOne({ _id: row.documentId, userId: row.userId, lifecycle: 'ACTIVE', pendingVersionId: row._id });

        if (!owner) continue;

        const restarted = await versions.findOneAndUpdate({ ...versionFilter(row), status: 'AWAITING_INDEX' }, {
          $inc: { generation: 1 }, $set: { status: 'STORED', attempts: 0, updatedAt: new Date(), nextReconcileAt: schedule() },
        }, { returnDocument: 'after' });

        if (restarted) await enqueue(restarted);
      }
    }

    const due = new Date();

    const batch = await versions.find({ nextReconcileAt: { $lte: due } }).sort({ nextReconcileAt: 1 }).limit(20).toArray();

    for (const row of batch) {
      try {
        const claimed = await versions.findOneAndUpdate({
          ...versionFilter(row), nextReconcileAt: { $lte: due },
        }, { $set: { nextReconcileAt: schedule() } }, { returnDocument: 'after' });

        if (!claimed) continue;

        if (claimed.status === 'UPLOADING') {
          await recoverUpload(claimed);

          continue;
        }

        const id = documentJobId(claimed._id.toHexString(), claimed.generation ?? 0);

        const failure = await queue.failure(id);

        if (failure && claimed.failure === 'ENQUEUE_FAILED') {
          await versions.updateOne({ ...versionFilter(claimed), failure: 'ENQUEUE_FAILED' }, {
            $set: { status: 'QUEUED' }, $unset: { failure: '' },
          });
        }

        if (failure) {
          await terminal(claimed, failure.failure, failure.attempts);
        } else if (claimed.status === 'STORED' || claimed.failure === 'ENQUEUE_FAILED') {
          await enqueue(claimed);
        } else if (pendingStates.includes(claimed.status)) {
          const fenced = await versions.updateOne({
            ...versionFilter(claimed), status: { $in: pendingStates },
          }, { $max: { queueWriteUntil: schedule() } });

          if (fenced.matchedCount) await queue.enqueue(payloadFor(claimed), id);
        }
      } catch {
        console.error('Document reconciliation will retry.');
      }
    }

    const letters = await deadLetters.find({ dueAt: { $lte: due } }).limit(20).toArray();

    for (const letter of letters) {
      try {
        const fenced = await versions.updateOne({
          _id: new ObjectId(letter.payload.versionId), documentId: new ObjectId(letter.payload.documentId),
          status: { $nin: ['CANCELLED', 'SUPERSEDED'] }, purgeAfter: { $exists: false },
        }, { $max: { queueWriteUntil: schedule() } });

        if (fenced.matchedCount) await queue.deadLetter(letter.payload, letter._id, letter.failure);

        await deadLetters.deleteOne({ _id: letter._id });
      } catch {
        await deadLetters.updateOne({ _id: letter._id }, { $set: { dueAt: schedule() } });
      }
    }
  }

  return { upload, replace, list, detail, retry, requestDeletion, verify, reconcile };
}

export type DocumentsService = Pick<ReturnType<typeof createDocumentsService>, 'upload' | 'replace' | 'list' | 'detail' | 'retry' | 'requestDeletion'>;
