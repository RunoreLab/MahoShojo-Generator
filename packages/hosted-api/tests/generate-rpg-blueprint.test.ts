import { describe, expect, it, vi } from 'vitest';
import type { RpgDraft } from '@mahoshojo/contracts/rpg';
import {
  createGenerateRpgBlueprintService,
  type GenerateRpgBlueprintDependencies,
} from '../src/generate-rpg-blueprint';
import { completeStep, createSafePublicAiError, jsonResponse, respondStep } from '../src/regular-generation';

const input = {
  requestId: '9bacd99e-73a0-4aa6-a7df-becf3c2c393b',
  source: { name: '萤', text: '擅长照亮前路。' },
};
const draft: RpgDraft = { style: 'bloom', growth: 'balanced', trait: '保护同伴', caution: '', skills: [] };

const request = (body: unknown = input, options: RequestInit = {}) => new Request(
  'https://example.test/api/generate-rpg-blueprint',
  {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
    ...options,
  },
);

const setup = (overrides: Partial<GenerateRpgBlueprintDependencies<string>> = {}) => {
  const calls: string[] = [];
  const dependencies: GenerateRpgBlueprintDependencies<string> = {
    resolveProvider: () => { calls.push('resolve'); return completeStep('system'); },
    reserve: async () => { calls.push('reserve'); return null; },
    enforceSafety: async () => { calls.push('safety'); return null; },
    generate: async () => { calls.push('generate'); return completeStep(draft); },
    logError: vi.fn(),
    ...overrides,
  };
  return { calls, service: createGenerateRpgBlueprintService(dependencies), dependencies };
};

describe('角色历练 Hosted 请求边界', () => {
  it('限流和安全检查均先于生成，成功响应只包含 draft', async () => {
    const { calls, service } = setup();
    const response = await service(request());
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ draft });
    expect(calls).toEqual(['resolve', 'reserve', 'safety', 'generate']);
  });

  it('为严格校验原 draft 的旧客户端投影，附带经过审核的新设计', async () => {
    const draftV2 = { ...draft, curve: { start: -8, mid: 0, end: 8 } };
    const { service } = setup({ generate: async () => completeStep(draftV2) });
    expect(await (await service(request())).json()).toEqual({ draft, draftV2 });
  });

  it('限制声明和实际字节大小，拒绝非法 JSON、缺失 UUID、越权字段和任意端点', async () => {
    const { calls, service } = setup();
    for (const [req, status] of [
      [new Request('https://example.test'), 405],
      [request(input, { headers: { 'content-type': 'text/plain' } }), 415],
      [request(input, { headers: { 'content-type': 'application/json', 'content-length': '999999' } }), 413],
      [request('字'.repeat(22_000)), 413],
      [request('{bad json'), 400],
      [request({ source: input.source }), 400],
      [request({ ...input, requestId: 'not-a-uuid' }), 400],
      [request({ ...input, source: { ...input.source, text: 'a'.repeat(6_001) } }), 400],
      [request({ ...input, source: { ...input.source, save: 'hidden-secret' } }), 400],
      [request({ ...input, skipSafety: true }), 400],
      [request({ ...input, customProvider: { providerId: 'system', modelId: 'default', apiKey: '', baseUrl: 'hidden-secret' } }), 400],
    ] as const) {
      const response = await service(req);
      expect(response.status).toBe(status);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.text()).not.toContain('hidden-secret');
    }
    expect(calls).toEqual([]);
  });

  it('任一前置条件拒绝或中途取消均不会继续派发', async () => {
    const controller = new AbortController();
    const generate = vi.fn();
    const enforceSafety = vi.fn(async () => jsonResponse({ error: '输入内容不合规' }, 400));
    const reserve = vi.fn(async () => jsonResponse({ error: '限流' }, 429));
    const denied = setup({ resolveProvider: () => respondStep(jsonResponse({}, 400)), reserve, enforceSafety, generate });
    expect((await denied.service(request())).status).toBe(400);
    expect(reserve).not.toHaveBeenCalled();
    const limited = setup({ reserve, enforceSafety, generate });
    expect((await limited.service(request())).status).toBe(429);
    expect(enforceSafety).not.toHaveBeenCalled();
    const unsafe = setup({ enforceSafety, generate });
    expect((await unsafe.service(request())).status).toBe(400);
    const aborted = setup({ enforceSafety: async () => { controller.abort(); return null; }, generate });
    expect((await aborted.service(request(input, { signal: controller.signal }))).status).toBe(499);
    expect(generate).not.toHaveBeenCalled();
  });

  it('只允许可信上游错误透传，内部异常不回显或写入日志', async () => {
    const failure = setup({ generate: async () => { throw new Error('hidden-secret'); } });
    const response = await failure.service(request());
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain('hidden-secret');
    expect(failure.dependencies.logError).toHaveBeenCalledWith(expect.objectContaining({
      name: 'HostedGenerationError', message: 'HOSTED_GENERATION_FAILED',
    }));
    const timeout = setup({
      generate: async () => { throw createSafePublicAiError({ code: 'AI_UPSTREAM_TIMEOUT', message: '上游超时' }); },
    });
    const wire = await timeout.service(request());
    expect(await wire.json()).toEqual({
      error: '角色成长方案生成失败', code: 'AI_UPSTREAM_TIMEOUT', message: '上游超时',
    });
  });
});
