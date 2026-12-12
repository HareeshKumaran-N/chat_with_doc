import { MongoClient } from 'mongodb';
import { Redis } from 'ioredis';
import { documentsEnv, readEnv } from '../config/env.ts';
import type { knowledgeIndexEnv } from '../config/env.ts';
import { createKnowledgeIndex } from '../knowledge/index.ts';
import { providerBudget } from '../knowledge/limits.ts';
import { createDocumentQueues } from './queue.ts';
import { createDocumentsService } from './service.ts';
import { createOriginalStorage } from './storage.ts';

export function createDocumentsRuntime() {
  const env = readEnv(documentsEnv);

  const storage = createOriginalStorage(env);

  const client = new MongoClient(env.MONGODB_URI, { serverSelectionTimeoutMS: 8_000, socketTimeoutMS: 15_000 });

  const queue = createDocumentQueues(env.REDIS_URL, env.DOCUMENT_QUEUE_NAME);

  const db = client.db(env.MONGODB_DB);

  const service = createDocumentsService({
    client, db, queue, storage, maxDocuments: env.UPLOAD_MAX_DOCUMENTS,
  });

  return {
    env, service, client, db, storage, queue,
    async close() {
      storage.close();

      await Promise.all([client.close(), queue.close()]);
    },
  };
}

export function createProviderRuntime(redisUrl: string, env: ReturnType<typeof knowledgeIndexEnv.parse>) {
  const redis = new Redis(redisUrl, { maxRetriesPerRequest: 1, commandTimeout: 5_000, connectTimeout: 5_000 });

  redis.on('error', () => console.error('Provider rate limit connection error.'));

  const budget = (provider: 'openai' | 'pinecone', requests: number, tokens: number) =>
    providerBudget(redis, env.KB_RATE_LIMIT_SCOPE, provider, requests, tokens);

  return {
    budget,
    index: createKnowledgeIndex(env.PINECONE_API_KEY, env.PINECONE_INDEX_NAME, budget('pinecone', env.PINECONE_REQUESTS_PER_MINUTE, env.PINECONE_EMBED_TOKENS_PER_MINUTE)),
    reserveSearch: (userId: string) => providerBudget(redis, `${env.KB_RATE_LIMIT_SCOPE}-search-${userId}`, 'pinecone', 10, 1).reserve(0),
    reserveChat: (userId: string) => providerBudget(redis, `${env.KB_RATE_LIMIT_SCOPE}-chat-${userId}`, 'openai', 6, 1).reserve(0),
    close: () => redis.disconnect(),
  };
}
