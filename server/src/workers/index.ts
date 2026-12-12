import { DelayedError, UnrecoverableError, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { z } from 'zod';
import { createDocumentCleanup } from '../documents/cleanup.ts';
import { documentJobSchema } from '../documents/queue.ts';
import { createDocumentsRuntime, createProviderRuntime } from '../documents/runtime.ts';
import { ingestionEnv, readEnv } from '../config/env.ts';
import { CapacityDelay } from '../knowledge/errors.ts';
import { createIngestion } from '../knowledge/ingest.ts';
import { createPdfExtractor } from '../knowledge/pdf.ts';

const pingJob = z.strictObject({ marker: z.uuid() });

try {
  const ingestEnv = readEnv(ingestionEnv);

  const runtime = createDocumentsRuntime();

  const { env, service } = runtime;

  try {
    await runtime.queue.limitWorkerConcurrency();
  } catch {
    await runtime.close();

    throw new Error('Could not configure worker concurrency.');
  }

  const providers = createProviderRuntime(env.REDIS_URL, ingestEnv);

  const reconcileCleanup = createDocumentCleanup(runtime.client, runtime.db, {
    removeOriginal: runtime.storage.removeOriginal,
    removeVersion: providers.index.removeVersion,
    removeVersionJobs: runtime.queue.removeVersionJobs,
  });

  const ingest = createIngestion({
    client: runtime.client, db: runtime.db, readOriginal: runtime.storage.read, index: providers.index,
    pdf: createPdfExtractor(ingestEnv.OPENAI_API_KEY, ingestEnv.OPENAI_EXTRACTION_MODEL, providers.budget('openai', ingestEnv.OPENAI_REQUESTS_PER_MINUTE, ingestEnv.OPENAI_TOKENS_PER_MINUTE)),
  });

  const connection = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });

  connection.on('error', () => console.error('Worker Redis connection error.'));

  const worker = new Worker(env.DOCUMENT_QUEUE_NAME, async (job, token) => {
    if (job.name === 'ping') {
      const payload = pingJob.safeParse(job.data);

      if (!payload.success) throw new UnrecoverableError('Invalid ping job.');

      return payload.data.marker;
    }

    const payload = documentJobSchema.safeParse(job.data);

    if (job.name !== 'verify' || !payload.success || !job.id) throw new UnrecoverableError('Invalid document job.');

    try {
      const failure = await service.verify(payload.data, job.id, job.attemptsMade + 1, ingest);

      if (failure) throw new UnrecoverableError(failure);
    } catch (error) {
      if (!(error instanceof CapacityDelay)) throw error;

      await job.moveToDelayed(error.until, token);

      throw new DelayedError();
    }
  }, { connection, concurrency: 1 });

  worker.on('error', () => console.error('BullMQ worker error.'));

  worker.on('ready', () => console.log('ViralLens document worker ready.'));

  let closing = false;

  let running: Promise<void> | undefined;

  function reconcile() {
    if (running || closing) return;

    running = service.reconcile(true).then(reconcileCleanup).catch(() => console.error('Document reconciliation will retry.'))
      .finally(() => {
        running = undefined;
      });
  }

  const timer = setInterval(reconcile, 30_000);

  reconcile();

  async function shutdown() {
    if (closing) return;

    closing = true;

    clearInterval(timer);

    try {
      await worker.close();

      await running;
    } catch {
      console.error('BullMQ worker shutdown failed.');

      process.exitCode = 1;
    } finally {
      connection.disconnect();

      providers.close();

      try {
        await runtime.close();
      } catch {
        process.exitCode = 1;
      }
    }
  }

  process.once('SIGINT', shutdown);

  process.once('SIGTERM', shutdown);
} catch (error) {
  console.error(error instanceof Error && error.message.startsWith('Missing or invalid environment variables:')
    ? error.message : 'Worker startup failed.');

  process.exitCode = 1;
}
