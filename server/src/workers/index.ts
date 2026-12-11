import { UnrecoverableError, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { z } from 'zod';
import { documentJobSchema } from '../documents/queue.ts';
import { createDocumentsRuntime } from '../documents/runtime.ts';

const pingJob = z.strictObject({ marker: z.uuid() });

try {
  const runtime = createDocumentsRuntime();

  const { env, service } = runtime;

  const connection = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });

  connection.on('error', () => console.error('Worker Redis connection error.'));
  const worker = new Worker(env.DOCUMENT_QUEUE_NAME, async (job) => {
    if (job.name === 'ping') {
      const payload = pingJob.safeParse(job.data);

      if (!payload.success) throw new UnrecoverableError('Invalid ping job.');
      return payload.data.marker;
    }
    const payload = documentJobSchema.safeParse(job.data);

    if (job.name !== 'verify' || !payload.success || !job.id) throw new UnrecoverableError('Invalid document job.');
    const failure = await service.verify(payload.data, job.id, job.attemptsMade + 1);

    if (failure) throw new UnrecoverableError(failure);
  }, { connection, concurrency: 2 });

  worker.on('error', () => console.error('BullMQ worker error.'));
  worker.on('ready', () => console.log('ViralLens document worker ready.'));

  let closing = false;

  let running: Promise<void> | undefined;

  const timer = setInterval(() => {
    if (running || closing) return;
    running = service.reconcile().catch(() => console.error('Document reconciliation will retry.'))
      .finally(() => { running = undefined; });
  }, 30_000);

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
      try { await runtime.close(); } catch { process.exitCode = 1; }
    }
  }

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
} catch (error) {
  console.error(error instanceof Error && error.message.startsWith('Missing or invalid environment variables:')
    ? error.message : 'Worker startup failed.');
  process.exitCode = 1;
}
