import { describe, expect, it, vi } from 'vitest';
import { findAiProviderPreset } from '@mahoshojo/ai-core/provider-catalog';
import { RPG_GENERATION_CONFIG, RPG_SYSTEM_PROMPT, buildRpgPrompt } from '@mahoshojo/ai-core/rpg';
import type { RpgDraft } from '@mahoshojo/contracts/rpg';
import { createGenerateRpgBlueprintRuntime } from '../src/generate-rpg-blueprint-runtime';
import { createNodeHostedServices } from '../src/node-runtime/default-services';
import { createPublicAiRateLimiter } from '../src/node-runtime/public-rate-limit';

const endpoint = 'https://example.test/api/generate-rpg-blueprint';
const source = { name: '星纱', text: '编织一面护盾，随后必须休息。' };
const requestId = '3cd4ecba-0f38-4d7f-8279-e22c307033ce';
const skill = {
  name: '星盾', source: '编织一面护盾', stage: 'early', effect: 'guard',
  condition: 'any', lowHp: false, spend: 0, exhaust: true,
} as const;
const draft: RpgDraft = {
  style: 'weave', growth: 'balanced', trait: '擅长防守', caution: '施法后要休息。', skills: [skill],
};
const custom = {
  providerId: 'openrouter', modelId: 'fixture-model', apiKey: 'fixture-custom-key',
  maxOutputTokens: 900_000, generationOverrides: { maxOutputTokens: 999_999 },
};
const request = (fields: object = {}, headers: Record<string, string> = {}) => new Request(endpoint, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '192.0.2.10', ...headers },
  body: JSON.stringify({ requestId, source, ...fields }),
});
const completion = (value: unknown = draft, finishReason = 'stop') => Response.json({
  id: 'fixture-id', object: 'chat.completion', created: 1, model: 'fixture-model',
  choices: [{
    index: 0, message: { role: 'assistant', content: typeof value === 'string' ? value : JSON.stringify(value) },
    finish_reason: finishReason,
  }],
  usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
});

const setup = (reply: () => Response = () => completion(), env = {}) => {
  let time = Date.now();
  const fetcher = vi.fn(async (_url: Parameters<typeof fetch>[0], _init?: RequestInit) => reply());
  const service = createNodeHostedServices({
    env: {
      AI_PROVIDERS_CONFIG: JSON.stringify(['first', 'second'].map((name) => ({
        name, model: 'fixture-model', type: 'openai', baseUrl: 'https://' + name + '.test/v1',
        apiKey: 'fixture-system-key', retryCount: 3, defaultMaxOutputTokens: 500_000,
        generationOverrides: { maxOutputTokens: 600_000 },
      }))),
      AI_LOAD_BALANCE_STRATEGY: 'sequential',
      NEXT_PUBLIC_ENABLE_SENSITIVE_WORD_FILTER: 'false',
      NEXT_PUBLIC_ENABLE_AI_SAFETY_CHECK: 'false',
      ...env,
    },
    getD1Client: () => null,
    now: () => new Date(time),
    fetch: fetcher,
  }).generateRpgBlueprintService;
  return { service, fetcher, advance: (ms: number) => { time += ms; } };
};

describe('角色历练 Hosted 默认组合与真实 SDK 出站', () => {
  it.each([
    ['站方默认', undefined, 'fixture-model'],
    ['站方指定', { ...custom, providerId: 'system', modelId: 'minimax-m3', apiKey: '' }, 'minimax-m3'],
    ['自备', custom, custom.modelId],
  ] as const)('%s 使用目录渠道、分离规则和资料，客户端无法提升输出上限', async (_label, customProvider, model) => {
    const { service, fetcher } = setup();
    const response = await service(request({ customProvider }, { 'x-mahoshojo-ai-meta': 'true' }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ draft });
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    const isCustom = customProvider?.providerId === custom.providerId;
    const base = isCustom ? findAiProviderPreset(custom.providerId)!.baseUrl : 'https://first.test/v1';
    expect(String(url)).toBe(base + '/chat/completions');
    expect(init?.redirect).toBe('manual');
    expect(new Headers(init?.headers).get('authorization')).toBe(
      isCustom ? 'Bearer fixture-custom-key' : 'Bearer fixture-system-key',
    );
    const body = JSON.parse(String(init?.body));
    expect(body.model).toBe(model);
    expect(body.max_tokens ?? body.max_completion_tokens).toBe(RPG_GENERATION_CONFIG.maxOutputTokens);
    expect(body.messages).toEqual([
      { role: 'system', content: RPG_SYSTEM_PROMPT },
      { role: 'user', content: buildRpgPrompt(source) },
    ]);
    expect(body.response_format).toBeUndefined();
    expect(JSON.stringify(body)).not.toMatch(/fixture-(system|custom)-key|3cd4ecba/);
  });

  it('经过 SDK、来源复核和安全处理后保留新设计，旧投影不含扩展键', async () => {
    const draftV2 = { ...draft, curve: { start: -8, mid: -4, end: 6 }, skills: [{ ...skill, rider: 'none' }] };
    const { service, fetcher } = setup(() => completion(draftV2));
    const response = await service(request());
    expect(await response.json()).toEqual({ draft, draftV2 });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('自备通道主动设定更低上限时予以保留', async () => {
    const { service, fetcher } = setup();
    const response = await service(request({
      customProvider: { ...custom, generationOverrides: { maxOutputTokens: 720 } },
    }));
    expect(response.status).toBe(200);
    const body = JSON.parse(String(fetcher.mock.calls[0]![1]?.body));
    expect(body.max_tokens ?? body.max_completion_tokens).toBe(720);
  });

  it('无效供应商、空密钥、未知站方模型均在占位前拒绝，无回落', async () => {
    const { service, fetcher } = setup();
    for (const customProvider of [
      { ...custom, providerId: 'made-up' },
      { ...custom, apiKey: '    ' },
      { ...custom, providerId: 'system', modelId: 'not-in-catalog', apiKey: '' },
    ]) {
      expect((await service(request({ customProvider }))).status).toBe(400);
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect((await service(request())).status).toBe(200);
  });

  it('并发重复提交只派发一次，按匿名 IP 段限流，冷却后仍阻止重放', async () => {
    const { service, fetcher, advance } = setup();
    const same = await Promise.all([service(request()), service(request())]);
    expect(same.map((response) => response.status).sort()).toEqual([200, 409]);
    const limited = await service(request(
      { requestId: crypto.randomUUID() },
      { 'cf-connecting-ip': '192.0.2.33', 'x-mahoshojo-user-id': '42', 'x-mahoshojo-activity-token': 'forged' },
    ));
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('120');
    advance(120_000);
    const duplicate = await service(request({ requestId: requestId.toUpperCase(), customProvider: custom }));
    expect(duplicate.status).toBe(409);
    expect(duplicate.headers.get('retry-after')).toBe('780');
    expect(fetcher).toHaveBeenCalledOnce();
    expect((await service(request({ requestId: crypto.randomUUID() }))).status).toBe(200);
    expect((await service(request({}, { 'cf-connecting-ip': '203.0.113.4' }))).status).toBe(200);
    advance(780_000);
    expect((await service(request())).status).toBe(200);
  });

  it('自备模型同样冷却，失败时不切站方模型、不重发', async () => {
    const { service, fetcher } = setup(() => Response.json({
      error: { message: 'rejected fixture-custom-key' },
    }, { status: 503 }));
    const failed = await service(request({ customProvider: custom }));
    expect(failed.status).toBe(500);
    expect(await failed.text()).not.toContain(custom.apiKey);
    const limited = await service(request({ customProvider: custom, requestId: crypto.randomUUID() }));
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('3');
    expect(fetcher).toHaveBeenCalledOnce();
    expect(String(fetcher.mock.calls[0]![0])).toContain(findAiProviderPreset('openrouter')!.baseUrl);
  });

  it.each([
    ['结构错误', 'hidden-model-output', 502, 'RPG_INVALID_OUTPUT'],
    ['正文前混入超长说明', 'a'.repeat(24_001) + JSON.stringify(draft), 502, 'RPG_INVALID_OUTPUT'],
    ['原文缺失', { ...draft, skills: [{ ...skill, source: 'hidden-model-output' }] }, 422, 'RPG_EVIDENCE_MISSING'],
  ] as const)('站方%s 时只派发一次且不回显原始输出', async (_label, result, status, code) => {
    const { service, fetcher } = setup(() => completion(result));
    const response = await service(request());
    expect(response.status).toBe(status);
    const body = await response.json();
    expect(body).toMatchObject({ code });
    expect(JSON.stringify(body)).not.toContain('hidden-model-output');
    expect((await service(request())).status).toBe(409);
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it.each(['length', 'content_filter'])('上游以 %s 中止时即使残留合法对象也不应用、不重试', async (reason) => {
    const { service, fetcher } = setup(() => completion(draft, reason));
    const response = await service(request());
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ code: 'RPG_INVALID_OUTPUT' });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('一部分没有出处时返回带提示的可用方案，保留已核对的技能', async () => {
    const { service, fetcher } = setup(() => completion({
      ...draft, skills: [skill, { ...skill, source: '不存在的绝招' }],
    }));
    const response = await service(request());
    expect(await response.json()).toEqual({
      draft: { ...draft, caution: expect.stringContaining('略去') },
    });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('输入被 AI 安全检查拒绝时不进入转换，重复点击也不会重复付费检查', async () => {
    const { service, fetcher } = setup(() => completion({ isUnsafe: true, reason: '内容策略' }), {
      NEXT_PUBLIC_ENABLE_AI_SAFETY_CHECK: 'true',
    });
    const blocked = await service(request({ customProvider: custom }));
    expect(blocked.status).toBe(400);
    expect(await blocked.json()).toMatchObject({ shouldRedirect: true });
    expect((await service(request({ customProvider: custom }))).status).toBe(409);
    expect(fetcher).toHaveBeenCalledOnce();
    const body = JSON.parse(String(fetcher.mock.calls[0]![1]?.body));
    expect(body.max_tokens ?? body.max_completion_tokens).toBe(1_024);
    expect(String(fetcher.mock.calls[0]![1]?.body)).toContain(source.text);
    expect(String(fetcher.mock.calls[0]![1]?.body)).not.toContain(custom.apiKey);
  });

  it('审核使用独立预算和站方通道，自备请求只在通过后派发', async () => {
    const { service, fetcher } = setup(() => completion(), { NEXT_PUBLIC_ENABLE_AI_SAFETY_CHECK: 'true' });
    fetcher.mockResolvedValueOnce(completion({ isUnsafe: false }));
    expect((await service(request({ customProvider: custom }))).status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const calls = fetcher.mock.calls.map(([, init]) => {
      const body = JSON.parse(String(init?.body));
      return [new Headers(init?.headers).get('authorization'), body.max_tokens ?? body.max_completion_tokens];
    });
    expect(calls).toEqual([['Bearer fixture-system-key', 1_024], ['Bearer fixture-custom-key', 3_072]]);
  });

  it('审核中止会传递到上游，取消后不发起提炼', async () => {
    const { service, fetcher } = setup(() => completion(), { NEXT_PUBLIC_ENABLE_AI_SAFETY_CHECK: 'true' });
    const controller = new AbortController();
    fetcher.mockImplementationOnce(async () => {
      controller.abort();
      throw new DOMException('Aborted', 'AbortError');
    });
    const aborted = await service(new Request(request({ customProvider: custom }), { signal: controller.signal }));
    expect(aborted.status).toBe(499);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0]![1]?.signal?.aborted).toBe(true);
  });

  it('输出检查和屏蔽替换不允许泄露敏感内容或篡改技能出处', async () => {
    const checkOutputSafety = vi.fn(async () => ({ hasSensitiveWords: false }));
    checkOutputSafety.mockResolvedValueOnce({ hasSensitiveWords: true });
    const { service } = createGenerateRpgBlueprintRuntime({
      findProvider: () => null,
      resolveModel: () => null,
      checkRateLimit: async () => null,
      enforceSafety: async () => null,
      generateWithAI: async () => draft,
      checkOutputSafety,
      applyShieldWords: (text) => ({ filteredText: text.replace('护盾', '花') }),
      logError: vi.fn(),
    });
    expect((await service(request())).status).toBe(400);
    expect((await service(request())).status).toBe(422);
  });

  it('占位绑定已验证用户，不能借变更 IP 重放；达到容量上限时保留全部有效占位', async () => {
    const limiter = createPublicAiRateLimiter({
      verifyActivityToken: async (token) => ({ userId: Number(token), expiresAt: '2100-01-01T00:00:00Z' }),
    });
    const req = request();
    const acquire = (uid: number, ip: string) => {
      req.headers.set('x-mahoshojo-activity-token', String(uid));
      req.headers.set('cf-connecting-ip', ip);
      return limiter.acquirePublicAiRateLimit({
        req, actionType: 'rpg_blueprint_generate', providerMode: 'custom', requestId, nowMs: 1_000,
      });
    };
    for (let uid = 1; uid <= 4_096; uid++) {
      const result = await acquire(uid, '192.0.2.1');
      if (!result.allowed) throw new Error('请求容量不足');
    }
    expect(await acquire(4_097, '192.0.2.1')).toMatchObject({ allowed: false, reason: 'request_capacity' });
    expect(await acquire(1, '203.0.113.52')).toMatchObject({ allowed: false, reason: 'duplicate_request' });
  });
});
