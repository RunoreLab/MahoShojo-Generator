import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import FreeGeneratorPage from '../src/pages/FreeGeneratorPage';
import { exportFreeResult, generateFree, saveFreeResult, type FreeInput } from '../src/pages/free/generation';
import * as bridge from '../src/platform/bridge';
import { inspectJsonCard } from '../src/platform/archive';
import { MAX_FILE_BYTES } from '../src/platform/files';
import type { DirectProfile } from '../src/platform/direct';

const profile: DirectProfile = {
  id: '44444444-4444-4444-8444-444444444444', name: '测试连接', baseUrl: 'https://example.invalid/v1',
  model: 'local-test', hasKey: true, allowPublicHttp: false,
};
const input: FreeInput = {
  prompt: '构思一位花店店主', schema: 'general', mode: 'non-stream', language: 'zh-CN',
  attachments: [{ name: '设定.txt', type: 'text/plain', content: '旧式铜铃' }],
};
const raw = JSON.stringify({ name: '铃兰', content: '她在门上系了一只铜铃。', signature: 'fake', isPreset: true, userAnswers: [] });

function setup(text = raw, current = profile) {
  const confirm = vi.fn(() => true);
  vi.stubGlobal('window', { confirm });
  const fetch = vi.fn(() => { throw new Error('不能从页面发起网络请求'); });
  vi.stubGlobal('fetch', fetch);
  const mobile = vi.spyOn(bridge, 'mobile').mockImplementation(async (operation, payload = {}) => {
    const { requestId } = payload as { requestId?: string };
    switch (operation) {
      case 'directProfile': return { profile: current };
      case 'directStart':
      case 'directCancel': return { requestId };
      case 'directPoll': return { requestId, status: 'completed', text };
      case 'cardInsert': return { written: true };
      case 'exportFile': return { saved: true };
      default: throw new Error('出现额外操作 ' + operation);
    }
  });
  return { confirm, fetch, mobile };
}

const generate = (draft: FreeInput = input, connection = profile) =>
  generateFree(draft, connection, new AbortController().signal, vi.fn());

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('移动端自由生成', () => {
  it('结构化生成等待首段时也有进度提示，最终仍解析同一次请求', async () => {
    vi.useFakeTimers();
    try {
      const { mobile, confirm } = setup();
      const wait = vi.fn();
      let complete = false;
      mobile.mockImplementation(async (op, payload) => {
        if (op === 'directProfile') return { profile };
        const { requestId } = payload as { requestId: string };
        if (op === 'directStart') return { requestId };
        if (op !== 'directPoll') throw new Error('意外请求');
        return complete ? { requestId, status: 'completed', text: raw } : { requestId, status: 'running', text: '' };
      });
      const result = generateFree(input, profile, new AbortController().signal, vi.fn(), wait);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(wait).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('30 秒'));
      complete = true;
      await vi.advanceTimersByTimeAsync(120);
      expect((await result).record.title).toBe('铃兰');
      expect(wait).toHaveBeenLastCalledWith('');
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(mobile.mock.calls.filter(([op]) => op !== 'directPoll').map(([op]) => op)).toEqual(['directProfile', 'directStart']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('初始页面使用共源表单，不自动生成、存储或发起网络请求', () => {
    const mobile = vi.spyOn(bridge, 'mobile');
    const html = renderToStaticMarkup(<FreeGeneratorPage navigate={vi.fn()} />);
    for (const label of ['自由生成', '魔法少女', '残兽', '通用角色卡', '情景', '通用情景卡', '提示词', '参考附件', '生成语言', '连接设置']) {
      expect(html).toContain(label);
    }
    expect(html).not.toContain('保存到本地卡库');
    expect(mobile).not.toHaveBeenCalled();
  });

  it('绑定当前模型，只向原生直连发送一次。移除伪造签名，保存及导出均等显式操作', async () => {
    const { mobile, fetch, confirm } = setup('~~~json\n' + raw + '\n~~~');
    const result = await generate();
    expect(mobile.mock.calls.map(([op]) => op)).toEqual(['directProfile', 'directStart', 'directPoll']);
    expect(confirm).toHaveBeenCalledOnce();
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining(profile.baseUrl));
    const request = mobile.mock.calls[1][1] as { profileId: string; messages: { role: string; content: string }[] };
    expect(request.profileId).toBe(profile.id);
    expect(request.messages.map(item => item.role)).toEqual(['system', 'user']);
    expect(request.messages[0].content).toContain('content');
    expect(request.messages[1].content).toContain(input.prompt);
    expect(request.messages[1].content).toContain('旧式铜铃');
    expect(result.record.provenance).toEqual({ kind: 'unsigned', execution: 'direct-remote' });
    expect(result.record.data).toEqual({ name: '铃兰', content: '她在门上系了一只铜铃。', templateId: '通用角色' });
    expect(await saveFreeResult(result)).toContain('已保存');
    await exportFreeResult(result);
    expect(mobile.mock.calls.slice(3).map(([op]) => op)).toEqual(['cardInsert', 'exportFile']);
    const file = mobile.mock.calls[4][1] as { name: string; mime: string; base64: string };
    expect(file).toMatchObject({ name: '铃兰.json', mime: 'application/json' });
    const bytes = Buffer.from(file.base64, 'base64');
    expect((await inspectJsonCard(bytes)).id).toBe(result.record.id);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ['general', '# 白铃\n名字：铃兰\n代号：白铃\n\n花店店主', '铃兰', 'character'],
    ['general-scenario', '# 夜市\n\n花店关门后', '夜市', 'scenario'],
  ] as const)('将 %s 的 Markdown 按通用卡模板投影，保留原文与本机执行标记', async (schema, text, title, cardType) => {
    const local = { ...profile, baseUrl: 'http://127.0.0.1:8000/v1', hasKey: false };
    const { mobile } = setup(text, local);
    const partial = vi.fn();
    const result = await generateFree({ ...input, mode: 'stream', schema }, local, new AbortController().signal, partial);
    expect(partial).toHaveBeenCalledWith(text);
    expect((mobile.mock.calls[1][1] as { messages: unknown[] }).messages).toHaveLength(1);
    expect(result.record).toMatchObject({ title, cardType, data: { content: text }, provenance: { execution: 'direct-local' } });
  });

  it.each([
    ['canshou', '逆钟', {
      name: '逆钟', appearance: '', materialAndSkin: '', featuresAndAppendages: '', coreConcept: '', coreEmotion: '',
      evolutionStage: '', attackMethod: '', specialAbility: '', origin: '', birthEnvironment: '', researcherNotes: '',
    }],
    ['magical-girl', '铃兰', {
      codename: '铃兰', appearance: { outfit: '', accessories: '', colorScheme: '', overallLook: '' },
      magicConstruct: { name: '', form: '', basicAbilities: [], description: '' },
      wonderlandRule: { name: '', description: '', tendency: '', activation: '' },
      blooming: { name: '', evolvedAbilities: [], evolvedForm: '', evolvedOutfit: '', powerLevel: '' },
      analysis: { personalityAnalysis: '', abilityReasoning: '', coreTraits: [], predictionBasis: '' },
    }],
  ] as const)('结构化 %s 生成后可以通过同一台设备的普通 JSON 导入预检', async (schema, title, data) => {
    setup(JSON.stringify({ ...data, signature: 'fake', isPreset: true }));
    const draft: FreeInput = { ...input, schema };
    const inflight = generate(draft);
    draft.schema = 'general-scenario';
    const { record } = await inflight;
    expect(record).toMatchObject({ title, cardType: 'character', provenance: { kind: 'unsigned' } });
    expect(record.data).not.toHaveProperty('signature');
    expect(record.data).not.toHaveProperty('isPreset');
    expect((await inspectJsonCard(new TextEncoder().encode(JSON.stringify(record.data)))).id).toBe(record.id);
  });

  it('结构化情景补充创建时间，拒绝模型提交的线上签名和伪造元信息', async () => {
    setup(JSON.stringify({
      title: '闭店之后', scenario_type: '调查', description: '铜铃在响',
      elements: { scene: { time: '凌晨', place: '花店', features: '' }, roles: [], events: '', atmosphere: '', development: [] },
      metadata: { signature: 'false', created_at: '1900' },
    }));
    const { record } = await generate({ ...input, schema: 'scenario' });
    expect(record.cardType).toBe('scenario');
    expect(record.data).toMatchObject({ title: record.title, metadata: { created_at: record.createdAt } });
    expect(JSON.stringify(record.data)).not.toContain('signature');
  });

  it('未确认、配置变更、空输入、超限或不支持的流式模板都不会派发', async () => {
    const { mobile, confirm } = setup();
    await expect(generate({ ...input, prompt: ' ' })).rejects.toThrow('提示词');
    await expect(generate({ ...input, prompt: '中'.repeat(400000) })).rejects.toThrow('1 MiB');
    await expect(generate({ ...input, mode: 'stream', schema: 'canshou' })).rejects.toThrow('流式');
    expect(mobile).not.toHaveBeenCalled();
    await expect(generate(input, { ...profile, id: 'different' })).rejects.toThrow('更换');
    confirm.mockReturnValue(false);
    await expect(generate()).rejects.toMatchObject({ name: 'AbortError' });
    expect(mobile.mock.calls.every(([op]) => op === 'directProfile')).toBe(true);
  });

  it('不把损坏的正文创建为卡片，也不外发修复或自动重试', async () => {
    const text = '这是说明，没有需要的结构化字段。';
    const { mobile } = setup(text);
    const partial = vi.fn();
    await expect(generateFree(input, profile, new AbortController().signal, partial)).rejects.toThrow('本地校验');
    expect(partial).toHaveBeenCalledWith(text);
    expect(mobile.mock.calls.map(([op]) => op)).toEqual(['directProfile', 'directStart', 'directPoll']);
  });

  it('未收到派发回执时不自动重发、不生成卡片', async () => {
    const { mobile } = setup();
    mobile.mockResolvedValueOnce({ profile }).mockRejectedValueOnce(new bridge.MobileError('派发结果未知'));
    await expect(generate()).rejects.toThrow('派发结果未知');
    expect(mobile.mock.calls.map(([op]) => op)).toEqual(['directProfile', 'directStart']);
  });

  it('请求在途停止时仅取消一次，迟到的完成响应不进入预览或卡库', async () => {
    const { mobile } = setup();
    let release!: () => void;
    let polling!: () => void;
    const started = new Promise<void>(resolve => { polling = resolve; });
    const wait = new Promise<void>(resolve => { release = resolve; });
    const controller = new AbortController();
    const partial = vi.fn();
    mobile.mockResolvedValueOnce({ profile })
      .mockImplementationOnce(async (_op, payload) => ({ requestId: (payload as { requestId: string }).requestId }))
      .mockImplementationOnce(async (_op, payload) => {
        polling();
        await wait;
        return { requestId: (payload as { requestId: string }).requestId, text: raw, status: 'completed' };
      });
    const run = generateFree(input, profile, controller.signal, partial);
    await started;
    controller.abort();
    controller.abort();
    release();
    await expect(run).rejects.toMatchObject({ name: 'AbortError' });
    expect(partial).not.toHaveBeenCalled();
    expect(mobile.mock.calls.map(([op]) => op)).toEqual(['directProfile', 'directStart', 'directPoll', 'directCancel']);
    await expect(generateFree(input, profile, controller.signal, partial)).rejects.toMatchObject({ name: 'AbortError' });
    expect(mobile).toHaveBeenCalledTimes(4);
  });

  it('保留回收站记录，导出取消或保存超限时可继续使用原始结果', async () => {
    const { mobile } = setup();
    const result = await generate();
    const duplicate = { ...result.record, deletedAt: result.record.updatedAt };
    mobile.mockResolvedValueOnce({ written: false }).mockResolvedValueOnce({ record: JSON.stringify(duplicate) });
    await expect(saveFreeResult(result)).rejects.toThrow('回收站');
    await expect(saveFreeResult({ ...result, byteLength: MAX_FILE_BYTES })).rejects.toThrow('1 MiB');
    mobile.mockResolvedValueOnce({ saved: false });
    await expect(exportFreeResult(result)).rejects.toThrow('取消');
    expect(mobile.mock.calls.slice(3).map(([op]) => op)).toEqual(['cardInsert', 'cardGet', 'exportFile']);
    expect(result.record.title).toBe('铃兰');
  });
});
