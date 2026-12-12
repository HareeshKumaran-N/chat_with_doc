import { z } from 'zod';
import { minimumChatCapacity } from '../chat/model.ts';

const origin = z.url({ protocol: /^https?$/ }).refine((value) => {
  const url = new URL(value);

  return url.origin === value;
}, 'Expected an HTTP origin without a path or query.');

export const apiEnv = z.object({
  CLERK_SECRET_KEY: z.string().regex(/^sk_(test|live)_.+/),
  CLERK_PUBLISHABLE_KEY: z.string().regex(/^pk_(test|live)_.+/),
  APP_ORIGIN: origin.default('http://localhost:3000'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  API_HOST: z.string().min(1).default('127.0.0.1'),
});

export const databaseEnv = z.object({
  MONGODB_URI: z.string().regex(/^mongodb(?:\+srv)?:\/\/\S+$/),
  MONGODB_DB: z.string().regex(/^[a-zA-Z0-9_-]+$/).default('virallens'),
});

const redisUrl = z.url({ protocol: /^rediss?$/ }).refine((value) => {
  const url = new URL(value);

  return url.protocol === 'rediss:' || ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
}, 'Remote Redis requires TLS.');

export const documentsEnv = databaseEnv.extend({
  REDIS_URL: redisUrl,
  DOCUMENT_QUEUE_NAME: z.string().regex(/^[a-zA-Z0-9_-]+$/).default('virallens-documents'),
  B2_ENDPOINT: z.string().min(1),
  B2_REGION: z.string().regex(/^[a-z0-9-]+$/),
  B2_BUCKET: z.string().min(1),
  B2_KEY_ID: z.string().min(1),
  B2_APPLICATION_KEY: z.string().min(1),
  UPLOAD_MAX_BYTES: z.coerce.number().int().min(1).max(50 * 1024 * 1024).default(10 * 1024 * 1024),
  UPLOAD_MAX_PDF_PAGES: z.coerce.number().int().positive().default(100),
  UPLOAD_MAX_DOCUMENTS: z.coerce.number().int().positive().default(50),
});

export const knowledgeIndexEnv = z.object({
  PINECONE_API_KEY: z.string().min(1),
  PINECONE_INDEX_NAME: z.string().min(1),
  PINECONE_REQUESTS_PER_MINUTE: z.coerce.number().int().positive().default(60),
  PINECONE_EMBED_TOKENS_PER_MINUTE: z.coerce.number().int().min(8_000).default(30_000),
  KB_RATE_LIMIT_SCOPE: z.string().regex(/^[a-zA-Z0-9_-]+$/).default('virallens'),
});

const openAIEnv = knowledgeIndexEnv.extend({
  OPENAI_API_KEY: z.string().min(1),
  OPENAI_REQUESTS_PER_MINUTE: z.coerce.number().int().positive().default(12),
  OPENAI_TOKENS_PER_MINUTE: z.coerce.number().int().min(7_000).default(30_000),
});

export const ingestionEnv = openAIEnv.extend({ OPENAI_EXTRACTION_MODEL: z.string().min(1) });

export const chatEnv = openAIEnv.extend({
  OPENAI_CHAT_MODEL: z.string().min(1),
  CHAT_HISTORY_MAX_MESSAGES: z.coerce.number().int().min(1).max(12).default(12),
  CHAT_HISTORY_TOKEN_BUDGET: z.coerce.number().int().positive().default(2000),
  CHAT_EVIDENCE_TOKEN_BUDGET: z.coerce.number().int().positive().default(6000),
}).superRefine((env, context) => {
  if (env.OPENAI_TOKENS_PER_MINUTE < minimumChatCapacity(env.CHAT_HISTORY_TOKEN_BUDGET, env.CHAT_EVIDENCE_TOKEN_BUDGET)) {
    context.addIssue({ code: 'custom', path: ['OPENAI_TOKENS_PER_MINUTE'], message: 'Chat context and output exceed the configured provider token capacity.' });
  }
});

export function readEnv<T>(schema: z.ZodType<T>): T {
  const result = schema.safeParse(process.env);

  if (!result.success) {
    const variables = result.error.issues.map((issue) => issue.path.join('.'));

    throw new Error(`Missing or invalid environment variables: ${variables.join(', ')}`);
  }

  return result.data;
}
