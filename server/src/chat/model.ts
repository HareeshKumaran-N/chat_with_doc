import { chatQuestionSchema } from '@virallens/shared/api';
import { z } from 'zod';
import { ApiError } from '../http-errors.ts';
import { CapacityDelay } from '../knowledge/errors.ts';
import { retryAt } from '../knowledge/limits.ts';
import type { ProviderBudget } from '../knowledge/limits.ts';
import { createStructuredModel, modelHttpError } from '../llm/openai-model.ts';
import { countTokens, prepareEvidence } from './context.ts';
import { masterPrompt } from './prompts/master.ts';
import { outputPrompt } from './prompts/output.ts';
import { routingPrompt } from './prompts/routing.ts';

const rewriteSchema = z.strictObject({
  intent: z.enum(['greeting', 'acknowledgement', 'capability', 'unrelated', 'document', 'analytical', 'follow_up', 'uncertain']),
  query: z.string(),
});

const answerSchema = z.strictObject({
  status: z.enum(['answered', 'abstained']),
  parts: z.array(z.strictObject({
    kind: z.enum(['fact', 'inference', 'limitation', 'clarification']),
    text: z.string(), support: z.array(z.strictObject({ id: z.string(), quote: z.string() })),
  })),
});

export type ModelAnswer = z.infer<typeof answerSchema>;
export type ModelEvidence = {
  id: string; name: string; text: string; coverage?: 'parent_block' | 'partial'; tableRows?: string[];
};
export type ModelHistory = {
  role: 'user' | 'assistant'; content: string;
  sources: { documentId: string; versionId: string }[];
};

export const chatDefaults = { historyMessages: 12, historyTokens: 2000, evidenceTokens: 6000 };

const answerTokens = 1600;

// Include strict output schemas and framing in shared provider reservations.
function requestWeight(schema: z.ZodType, instructions: string, input: unknown, maxTokens: number) {
  return countTokens({ instructions, input, schema: z.toJSONSchema(schema) }) + maxTokens + 512;
}

export function minimumChatCapacity(historyTokens: number, evidenceTokens: number) {
  const answer = requestWeight(answerSchema, `${masterPrompt}\n\n${outputPrompt}`, { question: '', query: '' }, answerTokens) + 3200;

  const route = requestWeight(rewriteSchema, routingPrompt, { question: '' }, 600) + 1600;

  return Math.max(answer + historyTokens + evidenceTokens, route + historyTokens) + 400;
}

export function chatBusy(error: CapacityDelay) {
  return new ApiError(429, 'CHAT_BUSY', 'Chat is temporarily limited. Try again shortly.', Math.max(1, Math.ceil((error.until - Date.now()) / 1000)));
}

export function createChatModel(apiKey: string, model: string, budget: ProviderBudget, evidenceTokens = chatDefaults.evidenceTokens) {
  async function generate<T>(schema: z.ZodType<T>, kind: 'rewrite' | 'answer', instructions: string, input: unknown, maxTokens: number) {
    const serialized = JSON.stringify(input);

    try {
      await budget.reserve(requestWeight(schema, instructions, input, maxTokens));

      const invoke = createStructuredModel({ apiKey, model, timeout: 25_000, maxTokens, instructions, schema, name: `virallens_chat_${kind}` });

      const response = await invoke(serialized);

      console.log(JSON.stringify({
        event: 'chat_model_usage', kind, model: response.model, status: response.status,
        inputTokens: response.inputTokens, outputTokens: response.outputTokens,
      }));

      return response.status === 'completed' && !response.refused ? response.output : null;
    } catch (error) {
      if (error instanceof SyntaxError) return null;

      if (error instanceof CapacityDelay) throw chatBusy(error);

      const provider = modelHttpError(error);

      if (provider?.status === 429 &&
        !['insufficient_quota', 'billing_hard_limit_reached'].includes(provider.code ?? '')) {
        try {
          await budget.defer(retryAt(provider.retryAfter));
        } catch (delay) {
          if (delay instanceof CapacityDelay) throw chatBusy(delay);
        }
      }

      throw new ApiError(503, 'CHAT_UNAVAILABLE', 'Chat could not reach the answer service. Try again later.');
    }
  }

  return {
    async rewrite(question: string, history: ModelHistory[]) {
      const result = await generate(rewriteSchema, 'rewrite', routingPrompt, { question, history }, 600);

      const rewritten = chatQuestionSchema.safeParse(result?.query);

      return rewritten.success && result ? { intent: result.intent, query: rewritten.data } : { intent: 'uncertain' as const, query: question };
    },
    async answer(question: string, query: string, evidence: ModelEvidence[], history: ModelHistory[]) {
      const bounded = prepareEvidence(evidence, evidenceTokens);

      if (!bounded.length) return { result: null, supplied: bounded };

      return generate(answerSchema, 'answer', `${masterPrompt}\n\n${outputPrompt}`, { question, query, history, evidence: bounded }, answerTokens).then((result) => ({ result, supplied: bounded }));
    },
  };
}

export type ChatModel = ReturnType<typeof createChatModel>;
