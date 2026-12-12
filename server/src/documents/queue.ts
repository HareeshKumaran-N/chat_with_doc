import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { documentFailureSchema, documentIdSchema } from '@virallens/shared/api';
import { z } from 'zod';

export const documentJobSchema = z.strictObject({ documentId: documentIdSchema, versionId: documentIdSchema });

export type DocumentJob = z.infer<typeof documentJobSchema>;

export type DocumentFailure = z.infer<typeof documentFailureSchema>;

export const verificationAttempts = 5;

export function documentJobId(versionId: string, generation: number) {
  return `verify-${versionId}-${generation}`;
}

export function createDocumentQueues(redisUrl: string, name: string) {
  const connection = new Redis(redisUrl, {
    maxRetriesPerRequest: 1, enableOfflineQueue: false, connectTimeout: 5_000, commandTimeout: 5_000,
  });

  connection.on('error', () => console.error('Document queue connection error.'));

  const jobs = new Queue<DocumentJob, void, 'verify'>(name, { connection });

  const deadLetters = new Queue<DocumentJob & { failure: DocumentFailure }, void, 'verification-failed'>(`${name}-dlq`, { connection });

  jobs.on('error', () => console.error('Document queue error.'));

  deadLetters.on('error', () => console.error('Document dead-letter queue error.'));

  return {
    async limitWorkerConcurrency() {
      await jobs.waitUntilReady();

      await jobs.setGlobalConcurrency(1);
    },
    async enqueue(payload: DocumentJob, id: string) {
      await jobs.add('verify', payload, {
        jobId: id, attempts: verificationAttempts, backoff: { type: 'exponential', delay: 10_000 },
        removeOnComplete: { age: 86_400, count: 1000 },
        removeOnFail: { age: 604_800, count: 2000 },
      });
    },
    async failure(id: string) {
      const job = await jobs.getJob(id);

      return job && await job.getState() === 'failed'
        ? { attempts: job.attemptsMade, failure: documentFailureSchema.safeParse(job.failedReason).data ?? 'VERIFY_UNAVAILABLE' as const }
        : null;
    },
    async deadLetter(payload: DocumentJob, id: string, failure: DocumentFailure) {
      await deadLetters.add('verification-failed', { ...payload, failure }, { jobId: id });
    },
    async removeVersionJobs(versionId: string, generation: number) {
      for (let attempt = 0; attempt <= generation; attempt += 1) {
        const id = documentJobId(versionId, attempt);

        for (const queue of [jobs, deadLetters]) {
          const job = await queue.getJob(id);

          // BullMQ rejects removing an active job. Reconciliation can try again later.
          if (job) await job.remove();
        }
      }
    },
    async close() {
      try {
        await Promise.all([jobs.close(), deadLetters.close()]);
      } finally {
        connection.disconnect();
      }
    },
  };
}

export type DocumentQueue = Pick<ReturnType<typeof createDocumentQueues>, 'enqueue' | 'failure' | 'deadLetter'>;
