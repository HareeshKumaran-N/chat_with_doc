import { Errors, Pinecone } from '@pinecone-database/pinecone';
import { IngestionError, CapacityDelay } from './errors.ts';
import { retryAt } from './limits.ts';
import type { ProviderBudget } from './limits.ts';
import type { IndexChunk } from './text.ts';

export type SearchHit = { _id: string; [property: string]: unknown };

export function createKnowledgeIndex(apiKey: string, name: string, budget: ProviderBudget) {
  const pinecone = new Pinecone({
    apiKey, maxRetries: 0,
    fetchApi: async (input, init) => {
      const timeout = AbortSignal.timeout(15_000);

      const response = await fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout });

      if (response.status === 429) {
        const quota = /monthly|(?:current|per) month|billing|insufficient.*credits/i.test(await response.clone().text().catch(() => ''));

        const header = response.headers.get('retry-after');

        // Keep quota and Retry-After details through the SDK's connection error wrapper.
        if (quota) throw new IngestionError('PROVIDER_QUOTA');

        throw new CapacityDelay(retryAt(header));
      }

      if (response.status === 402) throw new IngestionError('PROVIDER_QUOTA');

      return response;
    },
  });

  let target: Promise<{ host: string; model: string }> | undefined;

  async function call<T>(weight: number, action: () => Promise<T>) {
    await budget.reserve(weight);

    try {
      return await action();
    } catch (error) {
      // SDK error wrappers keep the original fetch failure in the cause chain.
      let cause: unknown = error;

      while (cause instanceof Error) {
        if (cause instanceof Errors.PineconeNotFoundError) throw cause;

        if (cause instanceof CapacityDelay) await budget.defer(cause.until);

        if (cause instanceof IngestionError) throw cause;

        cause = cause.cause;
      }

      throw new IngestionError('INDEX_UNAVAILABLE', true);
    }
  }

  function describe() {
    target ??= call(0, async () => {
      const index = await pinecone.indexes.describe(name);

      const field = index.schema?.fields?.chunk_text;

      const embedding = field && 'type' in field && field.type === 'string' && field.storeText !== false ? field.embed : undefined;

      if (!index.status.ready || embedding?.model !== 'llama-text-embed-v2') throw new IngestionError('INDEX_UNAVAILABLE', true);

      return { host: index.host, model: embedding.model };
    }).catch((error: unknown) => {
      target = undefined;

      throw error;
    });

    return target;
  }

  async function documents(namespace: string) {
    const { host } = await describe();

    return pinecone.index({ host, namespace }).documents;
  }

  return {
    maxTokens: budget.maxTokens,
    describe,
    async upsert(namespace: string, chunks: IndexChunk[], batchKey: string) {
      const index = await documents(namespace);

      const weight = chunks.reduce((sum, chunk) => sum + Buffer.byteLength(chunk.chunk_text), 0);

      const response = await call(weight, () => index.upsert({ documents: chunks.map((chunk) => ({ ...chunk, batchKey })) }));

      if (response.upsertedCount !== chunks.length) throw new IngestionError('INDEX_UNAVAILABLE', true);

      console.log(JSON.stringify({ event: 'index_batch_usage', records: chunks.length, embeddingTokens: response.usage?.embedTotalTokens }));
    },
    async search(namespace: string, query: string, filter: Record<string, unknown>, topK: number): Promise<SearchHit[]> {
      const index = await documents(namespace);

      const response = await call(Buffer.byteLength(query), () => index.search({
        scoreBy: [{ type: 'embed', field: 'chunk_text', query }], filter, topK,
        includeFields: ['chunk_text', 'versionId', 'extractionId', 'blockId'],
      }));

      return response.matches;
    },
    async removeVersion(namespace: string, host: string, versionId: string) {
      const index = pinecone.index({ host, namespace }).documents;

      const filter = { versionId: { $eq: versionId } };

      try {
        await call(0, () => index.delete({ filter }));

        const remaining = await call(0, () => index.fetch({ filter }));

        return Object.keys(remaining.documents).length === 0 && !remaining.pagination;
      } catch (error) {
        if (error instanceof Errors.PineconeNotFoundError) return true;

        throw error;
      }
    },
  };
}

export type KnowledgeIndex = Pick<ReturnType<typeof createKnowledgeIndex>, 'maxTokens' | 'describe' | 'upsert' | 'search'>;
