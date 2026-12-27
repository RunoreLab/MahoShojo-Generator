import { describe, expect, it, vi } from 'vitest';
import { buildRpgPrompt, RPG_GENERATION_CONFIG } from '@mahoshojo/ai-core/rpg';
import type { AiStreamEvent } from '@mahoshojo/ai-core/stream-events';
import type { AiExecutionRequest } from '@mahoshojo/contracts/ai-execution';
import { executeRpgGeneration } from '../src/features/rpg/generation';
import { withFixtureStreamReceipt } from './helpers/stream-receipt-fixture';

const requestId = 'bd349c61-73ff-4862-aeba-31d737b328bf';
const intent = { requestId, mode: 'hosted-json', generationMode: 'non-stream', modelId: 'default' } as const;
const source = { name: '雪', text: '冰盾可以抵挡攻击' };
const draft = { style: 'weave', growth: 'balanced', trait: '防守', caution: '', skills: [] };
const system = { profileId: '', providerTarget: { kind: 'system' } } as const;
const signal = () => new AbortController().signal;

describe('Desktop 角色历练生成', () => {
  it('优先载入 Hosted 的阶段配点，保留旧版响应兼容', async () => {
    const draftV2 = { ...draft, curve: { start: 2, mid: -6, end: -8 } };
    const invoke = vi.fn(async () => ({ status: 200, body: { draft, draftV2 } }));
    expect(await executeRpgGeneration({ ...system, invoke }, source, intent, signal())).toEqual(draftV2);
  });

  it('系统模型和托管 BYOK 只发送固定业务字段，密钥由原生端注入', async () => {
    const invoke = vi.fn(async () => ({ status: 200, body: { draft } }));
    const onHostedDispatchSettled = vi.fn();
    expect(await executeRpgGeneration({ ...system, invoke, onHostedDispatchSettled }, source, intent, signal())).toEqual(draft);
    const base = { requestId, routeId: 'generate-rpg-blueprint', body: { requestId, source } };
    expect(invoke).toHaveBeenCalledWith('hosted_ai_request', { request: base });
    expect(onHostedDispatchSettled).toHaveBeenCalledOnce();
    const providerTarget = { kind: 'preset', providerId: 'deepseek' } as const;
    const selected = { ...intent, modelId: 'custom-model', overrides: { temperature: 0.3 } };
    await executeRpgGeneration({ profileId: '', providerTarget, invoke }, source, selected, signal());
    expect(invoke).toHaveBeenLastCalledWith('hosted_ai_request', { request: {
      ...base, presetConfig: { providerId: 'deepseek', modelId: 'custom-model', generationOverrides: selected.overrides },
    } });
    expect(invoke).toHaveBeenCalledTimes(2);
  });
  it.each([
    { overrides: undefined, expected: 3_072 },
    { overrides: { maxOutputTokens: undefined, temperature: 0.5 }, expected: 3_072 },
    { overrides: { maxOutputTokens: 65_536, temperature: 0.4 }, expected: 3_072 },
    { overrides: { maxOutputTokens: 1_024, temperature: 0.1 }, expected: 1_024 },
  ])('直连只派发一次，任务和连接预算取较小值 $expected，保留其余偏好', async ({ overrides, expected }) => {
    const text = JSON.stringify(draft);
    const invoke = vi.fn(withFixtureStreamReceipt(async (command: string, args?: Record<string, unknown>) => {
      expect(command).toBe('stream_target_ai');
      expect(args?.target).toEqual({ kind: 'custom', profileId: 'local' });
      const request = args!.request as AiExecutionRequest;
      expect(request.maxOutputTokens).toBe(expected);
      expect(request.temperature).toBe(overrides?.temperature ?? RPG_GENERATION_CONFIG.temperature);
      expect(request.messages[0]?.content).toContain(RPG_GENERATION_CONFIG.systemPrompt);
      expect(request.messages[1]?.content).toBe(buildRpgPrompt(source));
      const channel = args!.onEvent as { onmessage(event: AiStreamEvent): void };
      const identity = { requestId, mode: request.mode, contractVersion: 1 as const };
      channel.onmessage({ ...identity, sequence: 0, type: 'started' });
      channel.onmessage({ ...identity, sequence: 1, type: 'text-delta', delta: text });
      channel.onmessage({ ...identity, sequence: 2, type: 'result', result: { ...identity, status: 'completed', finishReason: 'stop', output: { text } } });
    }));
    const profileId = 'local';
    const options = { profileId, providerTarget: { kind: 'custom' as const, profileId }, invoke, createChannel: () => ({}) };
    const result = await executeRpgGeneration(options, source, { ...intent, mode: 'direct-local', modelId: 'local-model', overrides }, signal());
    expect(result).toEqual(draft);
    expect(invoke).toHaveBeenCalledOnce();
  });
  it('拒绝代理任意端点、直连站方模型和预取消的调用', async () => {
    const invoke = vi.fn();
    const controller = new AbortController();
    controller.abort();
    await expect(executeRpgGeneration({ ...system, invoke }, source, intent, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    await expect(executeRpgGeneration({ ...system, invoke }, source, { ...intent, mode: 'direct-remote' }, signal())).rejects.toThrow();
    await expect(executeRpgGeneration({ invoke, profileId: 'local', providerTarget: { kind: 'custom', profileId: 'local' } }, source, intent, signal())).rejects.toThrow();
    expect(invoke).not.toHaveBeenCalled();
  });
  it('已派发后取消只停止同一请求，不接受迟到结果或重试', async () => {
    const controller = new AbortController();
    const onHostedDispatchSettled = vi.fn();
    let finish!: (value: unknown) => void;
    const pending = new Promise(resolve => { finish = resolve; });
    const invoke = vi.fn((command: string) => command === 'cancel_hosted_ai' ? Promise.resolve(true) : pending);
    const request = executeRpgGeneration({ ...system, invoke, onHostedDispatchSettled }, source, intent, controller.signal);
    controller.abort();
    finish({ status: 200, body: { draft } });
    await expect(request).rejects.toThrow('无法确认');
    expect(onHostedDispatchSettled).toHaveBeenCalledOnce();
    expect(invoke).toHaveBeenCalledWith('cancel_hosted_ai', { requestId });
    expect(invoke).toHaveBeenCalledTimes(2);
  });
  it('无效输出、限流或状态未知不重放，不把模型正文投影到错误提示', async () => {
    const onHostedDispatchSettled = vi.fn();
    const invoke = vi.fn()
      .mockResolvedValueOnce({ status: 200, body: { draft: { ...draft, level: 42 } } })
      .mockResolvedValueOnce({ status: 429, body: null, retryAfterSeconds: 53 })
      .mockRejectedValueOnce({ code: 'network-error', message: 'offline' });
    const generate = () => executeRpgGeneration({ ...system, invoke, onHostedDispatchSettled }, source, intent, signal());
    await expect(generate()).rejects.toThrow('校验失败');
    await expect(generate()).rejects.toThrow('53');
    expect(onHostedDispatchSettled).toHaveBeenCalledWith(53);
    await expect(generate()).rejects.toThrow('无法确认');
    expect(invoke).toHaveBeenCalledTimes(3);
  });
});
