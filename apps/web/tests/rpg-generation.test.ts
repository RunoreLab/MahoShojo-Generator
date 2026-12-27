import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RpgBlueprintRequestSchema } from '@mahoshojo/contracts/rpg';
import { generateWebRpgDraft } from '@/components/rpg/generation';
import { honoApiConfig } from '@/config/hono-api';

const identity = vi.hoisted(() => ({ isCurrent: vi.fn(() => true) }));
vi.mock('@/lib/auth', () => ({
  AuthIdentityChangedError: class extends Error { constructor() { super('账号已变化'); } },
  authStorage: { getOwnedAuthHeaders: async () => ({ identity, headers: { Authorization: 'Bearer test', 'x-mahoshojo-activity-token': 'activity-test' } }) },
}));
const endpoint = '/api/generate-rpg-blueprint';
const fetcher = vi.fn<typeof fetch>();
const config = { providerId: 'system', modelId: 'default', apiKey: '' };
const custom = { providerId: 'deepseek', modelId: 'custom-model', apiKey: ' synthetic-key ' };
const source = { name: '雪', text: '冰盾可以抵挡攻击' };
const draft = { style: 'weave', growth: 'balanced', trait: '防守', caution: '', skills: [] };
const cooldown = vi.fn();
const originalConfig = { ...honoApiConfig };
const generate = (provider = config, signal = new AbortController().signal) =>
  generateWebRpgDraft(source, provider, signal, cooldown);

beforeEach(() => {
  Object.assign(honoApiConfig, { enabled: true, routingMode: 'static-hono', origin: 'https://example.invalid' });
  vi.stubGlobal('fetch', fetcher);
  identity.isCurrent.mockReturnValue(true);
});
afterEach(() => {
  Object.assign(honoApiConfig, originalConfig);
  vi.unstubAllGlobals();
  fetcher.mockReset();
});

describe('角色历练的 Web 模型调用', () => {
  it('经真实生成意图发出一次 POST，只传角色摘录、请求标识和当前身份头', async () => {
    fetcher.mockResolvedValueOnce(Response.json({ draft }));
    expect(await generate()).toEqual(draft);
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe('https://example.invalid' + endpoint);
    expect(init).toMatchObject({ method: 'POST', credentials: 'omit' });
    const headers = new Headers(init!.headers);
    expect(headers.get('authorization')).toBe('Bearer test');
    expect(headers.get('x-mahoshojo-activity-token')).toBe('activity-test');
    expect(headers.get('content-type')).toBe('application/json');
    expect(RpgBlueprintRequestSchema.parse(JSON.parse(String(init!.body))).source).toEqual(source);
    expect(cooldown).toHaveBeenCalledOnce();
  });
  it('优先载入新版成长设计，异常时不自动换用旧版', async () => {
    const draftV2 = { ...draft, curve: { start: -7, mid: 0, end: 9 } };
    fetcher.mockResolvedValueOnce(Response.json({ draft, draftV2 }));
    expect(await generate()).toEqual(draftV2);
    fetcher.mockResolvedValueOnce(Response.json({ draft, draftV2: { ...draftV2, curve: {} } }));
    await expect(generate()).rejects.toThrow('格式');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('自备密钥仅在用户选择的预设通道发送，配置缺损不回退到站方模型', async () => {
    fetcher.mockResolvedValueOnce(Response.json({ draft }));
    const first = generate(custom);
    await first;
    const body = JSON.parse(String(fetcher.mock.calls[0]![1]!.body));
    expect(body.customProvider).toEqual({ ...custom, apiKey: 'synthetic-key' });
    for (const bad of [{ ...custom, apiKey: '' }, { ...custom, modelId: 'default' }, { ...custom, providerId: 'unregistered' }]) {
      await expect(generate(bad)).rejects.toThrow();
    }
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it('取消准备或切号后拒绝派发，也不开始冷却', async () => {
    const cancel = new AbortController();
    const pending = generate(config, cancel.signal);
    cancel.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    identity.isCurrent.mockReturnValueOnce(true).mockReturnValueOnce(false);
    await expect(generate()).rejects.toThrow('账号已变化');
    expect(fetcher).not.toHaveBeenCalled();
    expect(cooldown).not.toHaveBeenCalled();
  });
  it('依照服务端限流时间冷却，网络中断保持结果未知，不重放 POST', async () => {
    fetcher.mockResolvedValueOnce(Response.json({ error: '请稍后' }, { status: 429, headers: { 'Retry-After': '73' } }));
    await expect(generate()).rejects.toThrow('请稍后');
    expect(cooldown).toHaveBeenCalledWith(73_000);
    fetcher.mockRejectedValueOnce(new Error('offline'));
    await expect(generate()).rejects.toMatchObject({ code: 'AMBIGUOUS_OPERATION_OUTCOME' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(cooldown).toHaveBeenCalledTimes(2);
  });
  it('拒绝任意扩展字段与不存在于原文的技能证据', async () => {
    const skill = { name: '虚构', source: '操控时间', stage: 'early', effect: 'strike', condition: 'any', lowHp: false, spend: 0, exhaust: false };
    fetcher.mockResolvedValueOnce(Response.json({ draft: { ...draft, gold: 1 } }));
    await expect(generate()).rejects.toThrow('格式');
    fetcher.mockResolvedValueOnce(Response.json({ draft: { ...draft, skills: [skill] } }));
    await expect(generate()).rejects.toThrow('原文');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
