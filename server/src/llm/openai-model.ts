import { HumanMessage, isAIMessage } from '@langchain/core/messages';
import { ChatOpenAI } from '@langchain/openai';
import { z } from 'zod';

const responseMetadata = z.object({
  status: z.string().optional(),
  model: z.string().optional(),
  incomplete_details: z.object({ reason: z.string() }).nullish(),
});

export function createStructuredModel<T>({ apiKey, model, timeout, maxTokens, instructions, schema, name }: {
  apiKey: string; model: string; timeout: number; maxTokens: number; instructions: string; schema: z.ZodType<T>; name: string;
}) {
  const client = new ChatOpenAI({
    apiKey, model, timeout, maxTokens, maxRetries: 0, useResponsesApi: true,
    modelKwargs: { store: false, instructions },
    configuration: {
      fetch: async (input, init) => {
        const response = await fetch(input, init);

        if (!response.ok) return response;

        const body = await response.clone().json().catch(() => null);

        // LangChain parses JSON Schema output before exposing the response status.
        // Discard partial output so the caller can still detect truncation.
        if (body?.status === 'incomplete') return Response.json({ ...body, output: [] });

        return response;
      },
    },
  }).withStructuredOutput(schema, { name, method: 'jsonSchema', strict: true, includeRaw: true });

  return async (input: string, pdf?: Uint8Array) => {
    const tracingFlags = [
      process.env.LANGSMITH_TRACING, process.env.LANGSMITH_TRACING_V2,
      process.env.LANGCHAIN_TRACING, process.env.LANGCHAIN_TRACING_V2, process.env.LANGCHAIN_VERBOSE,
    ];

    if (tracingFlags.some((value) => value?.trim().toLowerCase() === 'true')) {
      throw new Error('Disable LangChain tracing and verbose logging before processing private documents.');
    }

    const message = new HumanMessage({
      content: [
        ...(pdf ? [{
          type: 'input_file', filename: 'batch.pdf', file_data: `data:application/pdf;base64,${Buffer.from(pdf).toString('base64')}`, detail: 'high',
        }] : []),
        { type: 'input_text', text: input },
      ],
    });

    const { raw, parsed } = await client.invoke([message]);

    const metadata = responseMetadata.safeParse(raw.response_metadata).data;

    const usage = isAIMessage(raw) ? raw.usage_metadata : undefined;

    const output = schema.safeParse(parsed);

    return {
      output: output.success ? output.data : null, status: metadata?.status, reason: metadata?.incomplete_details?.reason,
      refused: Boolean(raw.additional_kwargs.refusal),
      model: metadata?.model, inputTokens: usage?.input_tokens, outputTokens: usage?.output_tokens,
    };
  };
}

export function modelHttpError(error: unknown) {
  if (!(error instanceof Error)) return undefined;

  const { status, code, headers } = error as Error & {
    status?: number; code?: string; headers?: Headers;
  };

  if (typeof status !== 'number') return undefined;

  return { status, code, retryAfter: headers?.get?.('retry-after') ?? null };
}
