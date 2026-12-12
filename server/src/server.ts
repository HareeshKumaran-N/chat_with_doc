import { createApp } from './http/app.ts';
import { createChatModel } from './chat/model.ts';
import { createChatsService } from './chat/service.ts';
import { createDocumentsRuntime, createProviderRuntime } from './documents/runtime.ts';
import { apiEnv, chatEnv, readEnv } from './config/env.ts';
import { createKnowledgeSearch } from './knowledge/search.ts';

try {
  const env = readEnv(apiEnv);

  const ai = readEnv(chatEnv);

  // Keep the shared document connections available until HTTP requests finish.
  const documents = createDocumentsRuntime();

  const providers = createProviderRuntime(documents.env.REDIS_URL, ai);

  const { search, retrieve } = createKnowledgeSearch(documents.db, providers.index, providers.reserveSearch);

  const chats = createChatsService({
    client: documents.client,
    db: documents.db,
    retrieve,
    readOriginal: documents.storage.read,
    reserve: providers.reserveChat,
    historyMessages: ai.CHAT_HISTORY_MAX_MESSAGES,
    historyTokens: ai.CHAT_HISTORY_TOKEN_BUDGET,
    model: createChatModel(
      ai.OPENAI_API_KEY,
      ai.OPENAI_CHAT_MODEL,
      providers.budget('openai', ai.OPENAI_REQUESTS_PER_MINUTE, ai.OPENAI_TOKENS_PER_MINUTE),
      ai.CHAT_EVIDENCE_TOKEN_BUDGET
    ),
  });

  const app = createApp({
    appOrigin: env.APP_ORIGIN,
    clerk: { secretKey: env.CLERK_SECRET_KEY, publishableKey: env.CLERK_PUBLISHABLE_KEY },
    connectDatabase: () => documents.client.connect(),
    documents: {
      service: documents.service, maxBytes: documents.env.UPLOAD_MAX_BYTES, maxPages: documents.env.UPLOAD_MAX_PDF_PAGES,
      search,
    },
    chats,
  });

  const listener = app.listen(env.PORT, env.API_HOST, () => console.log(`ViralLens API listening on port ${env.PORT}`));

  listener.requestTimeout = 60_000;

  let closing = false;

  async function shutdown() {
    if (closing) return;

    closing = true;

    try {
      if (listener.listening) await new Promise<void>((resolve) => listener.close(() => resolve()));

      await documents.close();
    } catch {
      console.error('API shutdown failed.');

      process.exitCode = 1;
    } finally {
      providers.close();
    }
  }

  listener.on('error', () => {
    console.error('API could not bind to the configured address.');

    process.exitCode = 1;

    void shutdown();
  });

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, shutdown);
  }
} catch (error) {
  console.error(error instanceof Error && error.message.startsWith('Missing or invalid environment variables:')
    ? error.message : 'API startup failed.');

  process.exitCode = 1;
}
