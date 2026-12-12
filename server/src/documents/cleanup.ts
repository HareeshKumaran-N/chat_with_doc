import type { Db, MongoClient } from 'mongodb';
import type { DocumentRecord, ExtractionRecord, MessageRecord, VersionRecord } from '../db/models.ts';
import { CapacityDelay } from '../knowledge/errors.ts';
import type { createKnowledgeIndex } from '../knowledge/index.ts';
import type { createDocumentQueues, DocumentJob } from './queue.ts';
import type { createOriginalStorage } from './storage.ts';

const invalidatedAnswer = 'A source for this answer is no longer available.';

export function createDocumentCleanup(client: MongoClient, db: Db, {
  removeOriginal, removeVersion, removeVersionJobs,
}: Pick<ReturnType<typeof createOriginalStorage>, 'removeOriginal'> &
  Pick<ReturnType<typeof createKnowledgeIndex>, 'removeVersion'> &
  Pick<ReturnType<typeof createDocumentQueues>, 'removeVersionJobs'>) {
  const documents = db.collection<DocumentRecord>('documents');

  const versions = db.collection<VersionRecord>('document_versions');

  const extractions = db.collection<ExtractionRecord>('extractions');

  const messages = db.collection<MessageRecord>('messages');

  const deadLetters = db.collection<{ _id: string; payload: DocumentJob }>('document_dead_letters');

  async function purgeVersion(version: VersionRecord) {
    const { _id, userId, documentId, indexTarget, objectKey } = version;

    const versionId = _id.toHexString();

    if (indexTarget && !await removeVersion(userId, indexTarget, versionId)) throw new Error('Index cleanup remains pending.');

    if (!await removeOriginal(objectKey)) throw new Error('Original cleanup remains pending.');

    await removeVersionJobs(versionId, version.generation ?? 0);

    await client.withSession((session) => session.withTransaction(async () => {
      const now = new Date();

      const changed = await versions.updateOne({ _id, userId, documentId, purgedAt: { $exists: false } }, {
        $set: { purgedAt: now, updatedAt: now, originalFilename: 'Removed file' },
        $unset: {
          purgeAfter: '', objectVersionId: '', sha256: '', extractionConfigVersion: '', indexTarget: '',
          indexWriteUntil: '', queueWriteUntil: '', uploadLease: '', upsertedBatches: '', indexedBatches: '',
        },
      }, { session });

      if (!changed.matchedCount) return;

      await extractions.deleteMany({ userId, documentId, versionId: _id }, { session });

      await messages.updateMany({ userId, role: 'assistant', $or: [{ 'citations.versionId': _id }, { 'contextSources.versionId': _id }] }, {
        $set: { content: invalidatedAnswer, citations: [], contextSources: [], invalidatedAt: now, updatedAt: now },
      }, { session });

      await deadLetters.deleteMany({ 'payload.documentId': documentId.toHexString(), 'payload.versionId': versionId }, { session });
    }));
  }

  async function finishDeletion(document: DocumentRecord) {
    const { _id, userId } = document;

    const scope = { documentId: _id, userId };

    await client.withSession((session) => session.withTransaction(async () => {
      if (await versions.findOne({ ...scope, purgedAt: { $exists: false } }, { session })) {
        await documents.updateOne({ _id, userId, lifecycle: 'DELETING' }, {
          $set: { deleteCheckAt: new Date(Date.now() + 30_000) },
        }, { session });

        return;
      }

      const now = new Date();

      const changed = await documents.updateOne({ _id, userId, lifecycle: 'DELETING' }, {
        $set: { lifecycle: 'DELETED', name: 'Deleted document', tags: [], deletedAt: now, updatedAt: now },
        $unset: { description: '', uploadFingerprint: '', deleteCheckAt: '' },
      }, { session });

      if (!changed.matchedCount) return;

      await versions.deleteMany(scope, { session });
    }));
  }

  return async function reconcileCleanup() {
    const now = new Date();

    const available = {
      purgeAfter: { $lte: now },
      status: { $in: ['SUPERSEDED', 'CANCELLED'] as VersionRecord['status'][] },
      $and: ['uploadLease.until', 'indexWriteUntil', 'queueWriteUntil'].map((field) => ({
        $or: [{ [field]: { $exists: false } }, { [field]: { $lte: now } }],
      })),
    };

    const due = await versions.find(available).sort({ purgeAfter: 1 }).limit(10).toArray();

    for (const version of due) {
      const claimed = await versions.findOneAndUpdate({ _id: version._id, ...available }, {
        $set: { purgeAfter: new Date(Date.now() + 5 * 60_000) },
      }, { returnDocument: 'after' });

      if (!claimed) continue;

      try {
        await purgeVersion(claimed);
      } catch (error) {
        const next = error instanceof CapacityDelay ? error.until : Date.now() + 60_000;

        await versions.updateOne({ _id: claimed._id, purgeAfter: claimed.purgeAfter }, { $set: { purgeAfter: new Date(next) } });

        console.error('Document cleanup will retry.');
      }
    }

    const deleting = await documents.find({ lifecycle: 'DELETING', deleteCheckAt: { $lte: now } })
      .sort({ deleteCheckAt: 1 }).limit(10).toArray();

    for (const document of deleting) await finishDeletion(document);
  };
}
