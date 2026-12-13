import { z } from 'zod/v3';
import { createNodeRawStreamAiRuntime, createNodeStructuredAiRuntime } from '../src/node-runtime';
import type { AiTelemetry, RawReasoningStreamEvent } from '../src/node-runtime/types';

const provider = {
  name: 'test', apiKey: 'test', baseUrl: 'https://example.invalid/v1',
  type: 'openai' as const, model: 'minimax-m3', retryCount: 1,
};

function stream(parts: string[], model = provider.model) {
  const events: RawReasoningStreamEvent[] = [];
  const frames = parts.map(content => JSON.stringify({
    choices: [{ index: 0, delta: { content }, finish_reason: null }],
  }));
  const runtime = createNodeRawStreamAiRuntime({
    providers: [{ ...provider, model }],
    fetch: async () => new Response([...frames, '[DONE]'].map(frame => `data: ${frame}\n\n`).join(''), {
      headers: { 'content-type': 'text/event-stream' },
    }),
  });
  return runtime.generateWithStreamAI({ prompt: 'test' }, {
    onReasoningEvent(event) { events.push(event); },
  }).then(({ response }) => ({ response, events }));
}

it('MiniMax M3 跨分片提取推理，战报与元数据只进入正文', async () => {
  const body = '# 标题\n<!-- MAHOSHOJO_META {} -->';
  const { response, events } = await stream(['<th', 'ink>草', '稿.', '</thi', 'nk>' + body]);
  expect(await response.text()).toBe(body);
  expect(events[0]?.type).toBe('reasoning-start');
  expect(events.at(-1)?.type).toBe('reasoning-end');
  expect(events.flatMap(e => e.type === 'reasoning-delta' ? [e.text] : []).join('')).toBe('草稿.');
});

it('未闭合的推理不作为战报交付', async () => {
  const { response } = await stream(['<think>草稿']);
  await expect(response.text()).rejects.toThrow();
});

it('其他模型保留字面标签', async () => {
  const { response, events } = await stream(['<think>示例</think>'], 'other');
  expect(await response.text()).toBe('<think>示例</think>');
  expect(events).toEqual([]);
});

it('MiniMax M3 在结构化校验前分离推理，无需二次请求', async () => {
  const telemetry: AiTelemetry = {};
  const fetch = vi.fn(async () => Response.json({
    choices: [{ index: 0, message: { role: 'assistant', content: '<think>草稿</think>{"ok":true}' }, finish_reason: 'stop' }],
  }));
  const runtime = createNodeStructuredAiRuntime({ providers: [provider], fetch });
  await expect(runtime.generateWithAI('test', {
    systemPrompt: 'system', promptBuilder: () => 'prompt',
    schema: z.object({ ok: z.boolean() }), taskName: 'test',
  }, { telemetry })).resolves.toEqual({ ok: true });
  expect(telemetry.reasoning?.text).toBe('草稿');
  expect(fetch).toHaveBeenCalledTimes(1);
});
