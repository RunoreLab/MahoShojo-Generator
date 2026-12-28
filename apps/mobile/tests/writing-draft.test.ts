import { afterEach, describe, expect, it, vi } from 'vitest';
import * as bridge from '../src/platform/bridge';
import { generateDirect } from '../src/platform/direct';
import { discardWritingDraft, inspectWritingDraft, readWritingDraft } from '../src/platform/writing-draft';

const id = 'a10406d0-ae1f-4567-a8f3-cfb7e11d0ad7';
const draft = { requestId: id, units: 4, active: false, complete: false, saveFailed: false };
const first = { requestId: id, offset: 0, units: 4, complete: false, prompt: '故事', text: '猫🌙' };
const next = { requestId: id, offset: 3, units: 4, complete: false, text: '。' };

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('本机随笔草稿', () => {
  it('只读取草稿信息，未确认取回时不读取正文或连接', async () => {
    const call = vi.spyOn(bridge, 'mobile').mockResolvedValueOnce({ draft: null })
      .mockResolvedValueOnce({ draft: { ...draft, prompt: '未公开' } });
    expect(await inspectWritingDraft()).toBeNull();
    expect(await inspectWritingDraft()).toEqual(draft);
    expect(call.mock.calls).toEqual([['writingInspect'], ['writingInspect']]);
    for (const item of [false, undefined, {}, { ...draft, units: -1 }, { ...draft, units: 0.5 },
      { ...draft, units: 4194305 }, { ...draft, active: true, complete: true }, { ...draft, saveFailed: true, complete: true },
      { ...draft, requestId: 'bad' }, { ...draft, active: 0 }]) {
      call.mockResolvedValueOnce({ draft: item });
      await expect(inspectWritingDraft()).rejects.toThrow();
    }
  });

  it('按 UTF-16 游标读取完整片段，取回和删除都不会调用模型', async () => {
    const call = vi.spyOn(bridge, 'mobile').mockResolvedValueOnce(first).mockResolvedValueOnce(next)
      .mockResolvedValueOnce({ discarded: id });
    expect(await readWritingDraft(draft)).toEqual({ prompt: '故事', text: '猫🌙。' });
    await discardWritingDraft(draft);
    expect(call.mock.calls).toEqual([
      ['writingRead', { requestId: id, offset: 0 }],
      ['writingRead', { requestId: id, offset: 3 }],
      ['writingDiscard', { requestId: id }],
    ]);
  });

  it('保存正文前中断仍能取回输入，空页和终态变化都不能冒充完整正文', async () => {
    const call = vi.spyOn(bridge, 'mobile').mockResolvedValueOnce({ ...first, text: '', units: 0 });
    expect(await readWritingDraft({ ...draft, units: 0 })).toEqual({ prompt: '故事', text: '' });
    for (const bad of [{ offset: 1 }, { requestId: 'xxx' }, { text: '' }, { complete: true }, { units: 3 },
      { prompt: '' }, { text: '\uD83D' }, { text: '12345' }, { prompt: '风'.repeat(180001) }]) {
      call.mockResolvedValueOnce({ ...first, ...bad });
      await expect(readWritingDraft(draft)).rejects.toThrow();
    }
    call.mockResolvedValueOnce(first).mockResolvedValueOnce({ ...next, prompt: '另一段' });
    await expect(readWritingDraft(draft)).rejects.toThrow();
  });

  it('不删除仍在写入或已被替换的草稿', async () => {
    const call = vi.spyOn(bridge, 'mobile').mockResolvedValueOnce({ discarded: 'different' });
    await expect(discardWritingDraft({ ...draft, active: true })).rejects.toThrow();
    await expect(readWritingDraft({ ...draft, active: true })).rejects.toThrow();
    expect(call).not.toHaveBeenCalled();
    await expect(discardWritingDraft(draft)).rejects.toThrow('未能确认删除');
  });

  it('只有用户勾选并且确认后才给同一次随笔直连加上本机保存选项', async () => {
    const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
    vi.stubGlobal('window', { confirm });
    let requestId: string | undefined;
    const call = vi.spyOn(bridge, 'mobile').mockImplementation(async (operation, payload) => {
      if (operation === 'directProfile') return {
        profile: { id, name: '测试', model: 'test', baseUrl: 'https://invalid.example/v1', hasKey: false, allowPublicHttp: false },
      };
      if (operation === 'directStart') {
        requestId = (payload as { requestId: string }).requestId;
        return { requestId };
      }
      if (operation === 'directPoll') return { requestId, status: 'completed', text: '小猫' };
      throw new Error('意外调用');
    });
    const options = { keepWritingDraft: true } as const;
    const messages = [{ role: 'user' as const, content: '夜行' }];
    const signal = new AbortController().signal;
    await expect(generateDirect([{ role: 'system', content: '不保留' }], signal, undefined, { id }, options)).rejects.toThrow();
    expect(call).not.toHaveBeenCalled();
    await expect(generateDirect(messages, signal, undefined, { id }, options)).rejects.toMatchObject({ name: 'AbortError' });
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('保存在本机'));
    expect(call.mock.calls).toEqual([['directProfile']]);
    expect(await generateDirect(messages, signal, undefined, { id }, options)).toBe('小猫');
    expect(call.mock.calls.slice(1)).toEqual([
      ['directProfile'],
      ['directStart', { requestId, profileId: id, messages, keepWritingDraft: true }],
      ['directPoll', { requestId, offset: 0 }],
    ]);
  });
});
