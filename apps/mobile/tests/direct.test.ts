import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as bridge from '../src/platform/bridge';
import { readDirectTimeout, saveDirectTimeout } from '../src/platform/direct-timeout';
import {
  acknowledgePendingDirect, currentRequest, describeDirectError, followDirect, generateDirect,
  parseProfile, pendingDirectCount, readProfile, removeProfile, saveProfile,
} from '../src/platform/direct';

const profile = {
  id: 'f745c890-135b-43b7-8a0a-9e194aa2367e', name: 'Local', baseUrl: 'http://127.0.0.1:8421/v1',
  model: 'synthetic', hasKey: true, allowPublicHttp: false,
};
const id = 'aea932d1-249d-4fa3-8597-6a6b20d93661';
const messages = [{ role: 'user' as const, content: '短文' }];
const prompt = vi.fn((_question: string) => true);
beforeEach(() => {
  vi.stubGlobal('window', { confirm: prompt });
  prompt.mockReturnValue(true);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('直连配置和请求所有权', () => {
  it('等待提示和原型上的默认值不能代替本次随笔的主动勾选', async () => {
    const invoke = vi.spyOn(bridge, 'mobile').mockImplementation(async (op, payload) => {
      if (op === 'directProfile') return { profile };
      const { requestId } = payload as { requestId: string };
      return op === 'directStart' ? { requestId } : { requestId, status: 'completed', text: '桥灯' };
    });
    const options = { onWait: vi.fn() };
    Object.setPrototypeOf(options, { keepWritingDraft: true });
    await generateDirect(messages, new AbortController().signal, undefined, profile, options);
    expect(invoke.mock.calls[1][1]).not.toHaveProperty('keepWritingDraft');
    expect(prompt.mock.calls[0][0]).not.toContain('草稿');
    expect(options.onWait).not.toHaveBeenCalled();
  });

  it('中断提醒只读数量，确认不会重发、取消或清除原请求', async () => {
    const invoke = vi.spyOn(bridge, 'mobile').mockResolvedValueOnce({ count: 2 }).mockResolvedValueOnce({ count: 0 });
    const count = await pendingDirectCount();
    expect(count).toBe(2);
    await acknowledgePendingDirect(count);
    expect(invoke.mock.calls).toEqual([['directPending'], ['directAcknowledge', { count: 2 }]]);
    for (const invalid of [-1, 0, NaN, 1.5]) await expect(acknowledgePendingDirect(invalid)).rejects.toThrow();
    expect(invoke).toHaveBeenCalledTimes(2);
    for (const bad of [-1, 1.5, '1', Infinity, null, undefined]) {
      invoke.mockResolvedValueOnce({ count: bad });
      await expect(pendingDirectCount()).rejects.toThrow();
    }
    invoke.mockResolvedValueOnce({ count: 1 });
    await expect(acknowledgePendingDirect(2)).rejects.toThrow();
  });

  it('读取和保存使用公开投影，调用者无法取得凭据或含密钥的扩展字段', async () => {
    const extra = { profile: { ...profile, apiKey: 'fixture', secretRef: 'internal' } };
    const invoke = vi.spyOn(bridge, 'mobile').mockResolvedValue(extra);
    expect(await readProfile()).toEqual(profile);
    const { model, name, baseUrl, allowPublicHttp } = profile;
    expect(await saveProfile({ name, baseUrl, model, allowPublicHttp, apiKey: '' })).toEqual(profile);
    expect(() => parseProfile({ ...profile, hasKey: undefined })).toThrow();
    invoke.mockResolvedValueOnce({ profile: null });
    await removeProfile(profile.id);
    expect(invoke).toHaveBeenLastCalledWith('directDelete', { profileId: profile.id });
  });

  it('密钥暂不可用时保留配置管理能力，不得静默切换为无密钥发送', async () => {
    const unavailable = { ...profile, hasKey: false, keyUnavailable: true };
    const invoke = vi.spyOn(bridge, 'mobile').mockResolvedValue({ profile: unavailable });
    expect(await readProfile()).toEqual(unavailable);
    expect(() => parseProfile({ ...profile, keyUnavailable: true })).toThrow();
    await expect(generateDirect(messages, new AbortController().signal)).rejects.toThrow('密钥不可用');
    expect(prompt).not.toHaveBeenCalled();
    expect(invoke.mock.calls.map(call => call[0])).toEqual(['directProfile', 'directProfile']);
  });

  it('确认前绑定当前连接。拒绝发送、配置变化或操作已取消时都不会派发', async () => {
    const invoke = vi.spyOn(bridge, 'mobile').mockResolvedValue({ profile });
    const abort = new AbortController();
    await expect(generateDirect(messages, abort.signal, undefined, { id })).rejects.toThrow('连接已更换');
    prompt.mockReturnValue(false);
    await expect(generateDirect(messages, abort.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(prompt).toHaveBeenCalledWith(expect.stringContaining(profile.baseUrl));
    expect(prompt).toHaveBeenCalledWith(expect.stringContaining('明文'));
    abort.abort();
    await expect(generateDirect(messages, abort.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(invoke.mock.calls.map(call => call[0])).toEqual(['directProfile', 'directProfile']);
  });

  it('总时限是本机独立偏好，每次确认后只给该次原生请求传入快照', async () => {
    const stored = new Map<string, string>();
    vi.stubGlobal('window', { confirm: prompt, localStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    } });
    const invoke = vi.spyOn(bridge, 'mobile').mockImplementation(async (operation, raw) => {
      if (operation === 'directProfile') return { profile };
      const { requestId } = raw as { requestId: string };
      if (operation === 'directStart') return { requestId };
      if (operation === 'directPoll') return { requestId, text: '收到', status: 'completed' };
      throw new Error('意外请求');
    });
    const signal = new AbortController().signal;
    expect(readDirectTimeout()).toBeUndefined();
    await generateDirect(messages, signal);
    expect(invoke.mock.calls[1][1]).not.toHaveProperty('timeoutSeconds');
    expect(prompt.mock.calls[0]?.[0]).not.toContain('时限');
    expect(saveDirectTimeout(' 45 ')).toBe(45);
    expect([...stored.values()]).toEqual(['45']);
    expect(readDirectTimeout()).toBe(45);
    prompt.mockImplementationOnce(() => { saveDirectTimeout('86400'); return true; });
    await generateDirect(messages, signal, undefined, profile, { keepWritingDraft: true });
    expect(prompt.mock.calls[1]?.[0]).toContain('直连总时限为 45 秒');
    expect(invoke.mock.calls[4]).toEqual(['directStart', {
      requestId: expect.any(String), messages, profileId: profile.id, timeoutSeconds: 45, keepWritingDraft: true,
    }]);
    expect(readDirectTimeout()).toBe(86400);
    for (const raw of ['0', '-1', '1.5', '1e2', '0xA', 'NaN', '86401', ' 12 3 ', '任意']) {
      expect(() => saveDirectTimeout(raw)).toThrow('整数秒');
    }
    expect(readDirectTimeout()).toBe(86400);
    expect(saveDirectTimeout('')).toBeUndefined();
    expect(stored.size).toBe(0);
    expect(invoke.mock.calls.map(([op]) => op)).toEqual([
      'directProfile', 'directStart', 'directPoll', 'directProfile', 'directStart', 'directPoll',
    ]);
  });

  it('时限无法读取时不以无限时替代用户选择，写入失败不会泄露底层信息', async () => {
    vi.stubGlobal('window', { confirm: prompt, localStorage: {
      getItem: () => '无效',
      setItem: () => { throw new Error('secret'); },
    } });
    const invoke = vi.spyOn(bridge, 'mobile').mockResolvedValue({ profile });
    await expect(generateDirect(messages, new AbortController().signal)).rejects.toThrow('重新保存时限');
    expect(prompt).not.toHaveBeenCalled();
    expect(invoke.mock.calls).toEqual([['directProfile']]);
    expect(() => saveDirectTimeout('5')).toThrow('未能保存直连时限');
    expect(() => saveDirectTimeout('5')).not.toThrow('secret');
  });

  it('一个明确操作只发一次，请求 ID 与 UTF-16 分块游标贯穿到结束', async () => {
    let requestId: string | undefined;
    const invoke = vi.spyOn(bridge, 'mobile').mockImplementation(async (operation, payload) => {
      if (operation === 'directProfile') return { profile };
      if (operation === 'directStart') {
        requestId = (payload as { requestId: string }).requestId;
        return { requestId };
      }
      if (operation === 'directPoll') {
        return (payload as { offset: number }).offset === 0
          ? { requestId, text: '潮🌊', status: 'running' }
          : { requestId, text: '声', status: 'completed' };
      }
      throw new Error('意外请求');
    });
    const onText = vi.fn();
    expect(await generateDirect(messages, new AbortController().signal, onText, profile)).toBe('潮🌊声');
    expect(onText.mock.calls).toEqual([['潮🌊'], ['声']]);
    expect(invoke.mock.calls).toEqual([
      ['directProfile'], ['directStart', { requestId, profileId: profile.id, messages }],
      ['directPoll', { requestId, offset: 0 }], ['directPoll', { requestId, offset: 3 }],
    ]);
  });

  it('等待新正文时只提示一次，收到片段后重新计时，提示不改变派发、时限或草稿选项', async () => {
    vi.useFakeTimers();
    try {
      const wait = vi.fn();
      const frame = { status: 'running', text: '' };
      const invoke = vi.spyOn(bridge, 'mobile').mockImplementation(async (operation, payload) => {
        if (operation === 'directProfile') return { profile };
        const { requestId } = payload as { requestId: string };
        if (operation === 'directStart') return { requestId };
        if (operation !== 'directPoll') throw new Error('意外调用');
        return { requestId, ...frame };
      });
      const out = generateDirect(messages, new AbortController().signal, undefined, profile, { onWait: wait });
      await vi.advanceTimersByTimeAsync(29_999);
      expect(wait).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(5_001);
      expect(wait.mock.calls).toEqual([[expect.stringContaining('不会自动重发')]]);
      frame.text = '桥';
      await vi.advanceTimersByTimeAsync(120);
      frame.text = '';
      expect(wait.mock.calls[1]).toEqual(['']);
      await vi.advanceTimersByTimeAsync(29_800);
      expect(wait).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(240);
      expect(wait.mock.calls[2]).toEqual([expect.stringContaining('30 秒')]);
      frame.status = 'completed';
      frame.text = '灯';
      await vi.advanceTimersByTimeAsync(120);
      await expect(out).resolves.toBe('桥灯');
      expect(wait.mock.calls[3]).toEqual(['']);
      expect(prompt).toHaveBeenCalledTimes(1);
      expect(prompt.mock.calls[0][0]).not.toMatch(/保存在本机|时限/);
      expect(invoke.mock.calls.filter(([op]) => op !== 'directPoll')).toEqual([
        ['directProfile'], ['directStart', { requestId: expect.any(String), profileId: profile.id, messages }],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['abort', 'failed'] as const)('重看原请求时等待提示在 %s 后清除，不会重发或取消原请求', async end => {
    vi.useFakeTimers();
    try {
      const wait = vi.fn();
      const controller = new AbortController();
      const invoke = vi.spyOn(bridge, 'mobile').mockResolvedValue({ requestId: id, status: 'running', text: '' });
      const pending = followDirect(id, controller.signal, undefined, wait);
      const rejected = expect(pending).rejects.toThrow(end === 'abort' ? '已停止' : '连接已断开');
      await vi.advanceTimersByTimeAsync(30_120);
      expect(wait).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('30 秒'));
      if (end === 'abort') controller.abort();
      else invoke.mockResolvedValueOnce({ requestId: id, status: 'failed', text: '', error: '连接已断开' });
      await vi.advanceTimersByTimeAsync(120);
      await rejected;
      expect(wait).toHaveBeenLastCalledWith('');
      expect(invoke.mock.calls.every(([op]) => op === 'directPoll')).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('派发回执到达前用户停止，只取消该请求一次', async () => {
    const abort = new AbortController();
    const invoke = vi.spyOn(bridge, 'mobile').mockImplementation(async (op, payload) => {
      if (op === 'directProfile') return { profile };
      if (op === 'directStart') abort.abort();
      return { requestId: (payload as { requestId: string }).requestId };
    });
    await expect(generateDirect(messages, abort.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(invoke.mock.calls.map(call => call[0])).toEqual(['directProfile', 'directStart', 'directCancel']);
    expect(invoke.mock.calls[2][1]).toEqual({ requestId: (invoke.mock.calls[1][1] as { requestId: string }).requestId });
  });

  it.each(['回执丢失', '回执错配', '取消未确认'])('派发期间停止且%s，仍按原 ID 停止一次', async mode => {
    const abort = new AbortController();
    let idFromStart: string | undefined;
    const invoke = vi.spyOn(bridge, 'mobile').mockImplementation(async (op, payload) => {
      if (op === 'directProfile') return { profile };
      if (op === 'directStart') {
        idFromStart = (payload as { requestId: string }).requestId;
        abort.abort();
        if (mode === '回执错配') return { requestId: profile.id };
        throw new Error('unknown');
      }
      if (op === 'directCancel' && mode !== '取消未确认') return { requestId: idFromStart };
      throw new Error('unknown');
    });
    const result = generateDirect(messages, abort.signal);
    if (mode === '取消未确认') await expect(result).rejects.toThrow('未能确认停止');
    else await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    expect(invoke.mock.calls.map(call => call[0])).toEqual(['directProfile', 'directStart', 'directCancel']);
    expect(invoke.mock.calls[2][1]).toEqual({ requestId: idFromStart });
  });

  it('派发结果不确定时不重放，底层异常不直接展示', async () => {
    const invoke = vi.spyOn(bridge, 'mobile').mockResolvedValueOnce({ profile }).mockRejectedValueOnce(new Error('secret'));
    const result = await generateDirect(messages, new AbortController().signal).catch(describeDirectError);
    expect(result).not.toContain('secret');
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('停止查看不会停止原始任务，重读失败尾帧能保留正文', async () => {
    const invoke = vi.spyOn(bridge, 'mobile').mockResolvedValueOnce({ requestId: id })
      .mockResolvedValueOnce({ requestId: id, status: 'failed', text: '未完', error: '连接已断开' });
    const onText = vi.fn();
    expect(await currentRequest()).toBe(id);
    await expect(followDirect(id, new AbortController().signal, onText)).rejects.toThrow('连接已断开');
    expect(onText).toHaveBeenCalledWith('未完');
    await expect(followDirect(id, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' });
    expect(invoke.mock.calls.map(call => call[0])).toEqual(['directCurrent', 'directPoll']);
  });

  it.each([{ requestId: profile.id, text: '串线', status: 'running' },
    { requestId: id, text: 'x'.repeat(16385), status: 'running' },
    { requestId: id, text: '', status: 'unknown' },
  ])('拒绝不属于该任务或格式无效的分块 %#', async frame => {
    vi.spyOn(bridge, 'mobile').mockResolvedValue(frame);
    const append = vi.fn();
    await expect(followDirect(id, new AbortController().signal, append)).rejects.toThrow('异常');
    expect(append).not.toHaveBeenCalled();
  });
});
