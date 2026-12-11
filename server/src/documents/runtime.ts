import { MongoClient } from 'mongodb';
import { documentsEnv, readEnv } from '../env.ts';
import { createDocumentQueues } from './queue.ts';
import { createDocumentsService } from './service.ts';
import { createOriginalStorage } from './storage.ts';

export function createDocumentsRuntime() {
  const env = readEnv(documentsEnv);

  const storage = createOriginalStorage(env);

  const client = new MongoClient(env.MONGODB_URI, { serverSelectionTimeoutMS: 8_000, socketTimeoutMS: 15_000 });

  const queue = createDocumentQueues(env.REDIS_URL, env.DOCUMENT_QUEUE_NAME);

  const service = createDocumentsService({
    client, db: client.db(env.MONGODB_DB), queue, storage, maxDocuments: env.UPLOAD_MAX_DOCUMENTS,
  });

  return {
    env, service,
    async close() {
      storage.close();
      await Promise.all([client.close(), queue.close()]);
    },
  };
}
