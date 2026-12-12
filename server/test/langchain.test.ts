import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createChatModel } from '../src/chat/model.ts';
import { CapacityDelay } from '../src/knowledge/errors.ts';
import type { ProviderBudget } from '../src/knowledge/limits.ts';
import { createPdfExtractor, SplitPdfBatch } from '../src/knowledge/pdf.ts';

const budget: ProviderBudget = {
  maxTokens: 30_000,
  async reserve() {},
  async defer(until) {
    throw new CapacityDelay(until);
  },
};

function response(text: string, status = 'completed') {
  return Response.json({
    id: 'resp_fixture', object: 'response', status, model: 'fixture-model', created_at: 1,
    incomplete_details: status === 'incomplete' ? { reason: 'max_output_tokens' } : null,
    usage: { input_tokens: 30, output_tokens: 10, total_tokens: 40 },
    output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] }],
  });
}

test('LangChain preserves high-detail PDF input and truncation without retrying the provider', async (t) => {
  let calls = 0;

  let mode: 'success' | 'truncated' | 'limited' = 'success';

  t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    calls += 1;

    const body = JSON.parse(String(options.body));

    assert.equal(body.store, false);

    assert.equal(body.max_output_tokens, 4000);

    assert.equal(body.text.format.strict, true);

    assert.equal(body.text.format.schema.properties.pages.items.properties.blocks.items.anyOf.length, 3);

    assert(body.input.some((entry: { content?: { type: string; detail?: string }[] }) =>
      entry.content?.some((block) => block.type === 'input_file' && block.detail === 'high')));

    if (mode === 'truncated') return response('{"pages": [', 'incomplete');

    if (mode === 'limited') return Response.json({ error: { message: 'Slow down', code: 'rate_limit_exceeded' } }, {
      status: 429, headers: { 'retry-after': '30' },
    });

    return response('{"pages":[{"pageNumber":1,"unreadable":false,"blocks":[]}]}');
  });

  const extractor = createPdfExtractor('fixture-key', 'fixture-model', budget);

  const bytes = new Uint8Array([1]);

  assert.deepEqual((await extractor.extract(bytes, 4, 1, {}))[0].source, { kind: 'page', pageNumber: 5 });

  mode = 'truncated';

  await assert.rejects(extractor.extract(bytes, 4, 1, {}), SplitPdfBatch);

  mode = 'limited';

  await assert.rejects(extractor.extract(bytes, 4, 1, {}), (error) =>
    error instanceof CapacityDelay && error.until - Date.now() >= 29_000);

  assert.equal(calls, 3);
});

test('LangChain returns the existing structured rewrite and answer contracts', async (t) => {
  t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body));

    assert.equal(body.store, false);

    return body.text.format.name === 'virallens_chat_rewrite' ? response('{"query":"leave eligibility"}') :
      response('{"status":"answered","claims":[{"text":"Full-time employees qualify.","support":[{"id":"E1","quote":"full-time employees"}]}]}');
  });

  const chat = createChatModel('fixture-key', 'fixture-model', budget);

  assert.equal(await chat.rewrite('Who qualifies?', ['How much is the leave?']), 'leave eligibility');

  const answer = await chat.answer('Who qualifies?', 'leave eligibility', [{ id: 'E1', text: 'full-time employees', name: 'Policy' }]);

  assert.equal(answer.result?.status, 'answered');

  assert.equal(answer.result?.claims[0].support[0].id, 'E1');
});
