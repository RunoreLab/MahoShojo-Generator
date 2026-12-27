import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RPG_GENERATION_CONFIG } from '@mahoshojo/ai-core/rpg';
import {
  activeHero, emptyWorld, enlist, parseWorld, PRESETS, startDuel, updateHero,
} from '@mahoshojo/domain/rpg';
import { digestLocalCardPayloadV1 } from '@mahoshojo/local-library/digest';
import type { LocalCardRecordV1 } from '@mahoshojo/local-library/record';
import * as game from '@mahoshojo/ui-web/rpg';
import type { RpgLibraryProps } from '@mahoshojo/ui-web/rpg/ports';
import RpgPage from '../src/pages/RpgPage';
import { LocalCharacters, readCharacterIndex, selectCharacter } from '../src/pages/rpg/LocalCharacters';
import * as bridge from '../src/platform/bridge';
import * as navigation from '../src/platform/navigation';
import { createRpgProvider, rpgStorage } from '../src/platform/rpg';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('角色历练本机存档', () => {
  it('首屏复用共享游戏，未打开卡库时不渲染在线随机入口或派发请求', () => {
    const call = vi.spyOn(bridge, 'mobile');
    const html = renderToStaticMarkup(<RpgPage navigate={vi.fn()} />);
    expect(html).toContain('角色历练');
    expect(html).toContain('正在打开本机存档');
    const online = vi.fn(() => <span>公开卡库</span>);
    const modal = { isOpen: false, selectedType: 'character' as const, onClose: vi.fn() };
    expect(renderToStaticMarkup(<LocalCharacters modal={modal}>{online}</LocalCharacters>)).toBe('');
    expect(online).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
  });

  it('离开保护覆盖写入、生成、编辑、未保存以及异步导出，独立备份保持原始字节且避免重复启动', async () => {
    const page = vi.spyOn(game, 'RpgPage').mockReturnValue(<div />);
    const guard = vi.spyOn(navigation, 'useLeaveGuard').mockImplementation(() => {});
    const call = vi.spyOn(bridge, 'mobile').mockResolvedValue({ saved: true });
    renderToStaticMarkup(<RpgPage navigate={vi.fn()} />);
    const { protection, download } = page.mock.calls[0][0];
    const [shouldBlock] = guard.mock.calls[0];
    expect(shouldBlock()).toBe(false);
    for (const flag of ['writing', 'generating', 'editing', 'unsaved'] as const) {
      protection.current[flag] = true;
      expect(shouldBlock()).toBe(true);
      protection.current[flag] = false;
    }
    const name = 'MahoShojo-RPG-recovery.json';
    const text = '{ "原文": "青岚" }';
    download(name, text);
    download(name, text);
    expect(shouldBlock()).toBe(true);
    await vi.waitFor(() => expect(shouldBlock()).toBe(false));
    expect(call.mock.calls).toEqual([['exportFile', {
      name, mime: 'application/json', base64: Buffer.from(text, 'utf8').toString('base64'),
    }]]);
  });

  it('离线创建预设角色、保存并读回未结束的初战，版本独立于游戏规则', async () => {
    const joined = enlist(emptyWorld(), PRESETS[0], 'a'.repeat(32), 46);
    const world = updateHero(joined, startDuel(activeHero(joined)!, { mode: 'tutorial' }));
    const document = JSON.stringify(world);
    const call = vi.spyOn(bridge, 'mobile')
      .mockResolvedValueOnce({ version: 1, revision: 0, document: null })
      .mockResolvedValueOnce({ version: 1, revision: 1 })
      .mockResolvedValueOnce({ version: 1, revision: 1, document });
    expect(await rpgStorage.read()).toEqual({ revision: 0, document: null });
    expect(await rpgStorage.write(0, document)).toBe(1);
    const saved = await rpgStorage.read();
    expect(parseWorld(saved.document!)).toEqual(world);
    expect(call.mock.calls).toEqual([
      ['rpgRead', { version: 1 }],
      ['rpgWrite', { version: 1, expectedRevision: 0, document }],
      ['rpgRead', { version: 1 }],
    ]);
  });

  it('读到不一致或损坏的协议不重置，拒绝溢出版本与超过 4 MiB 的中文存档', async () => {
    const call = vi.spyOn(bridge, 'mobile')
      .mockResolvedValueOnce({ version: 1, revision: 1, document: null })
      .mockResolvedValueOnce({ version: 2, revision: 1, document: '{}' });
    await expect(rpgStorage.read()).rejects.toThrow('已停止写入');
    await expect(rpgStorage.read()).rejects.toThrow('已停止写入');
    await expect(rpgStorage.write(Number.MAX_SAFE_INTEGER, '{}')).rejects.toThrow('格式无效');
    await expect(rpgStorage.write(1, JSON.stringify({ text: '界'.repeat(1_400_000) }))).rejects.toThrow('4 MiB');
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('冲突、回执错序和未知错误均停止写入，不自动重发或显示桥异常细节', async () => {
    const call = vi.spyOn(bridge, 'mobile')
      .mockRejectedValueOnce(new bridge.MobileError('rpg-conflict'))
      .mockResolvedValueOnce({ version: 1, revision: 4 })
      .mockRejectedValueOnce(new Error('private-content'));
    await expect(rpgStorage.write(2, '{}')).rejects.toThrow('已有更新');
    await expect(rpgStorage.write(2, '{}')).rejects.toThrow('无法确认');
    await expect(rpgStorage.read()).rejects.toThrow('无法确认');
    expect(call).toHaveBeenCalledTimes(3);
  });
});

async function character(id: string): Promise<LocalCardRecordV1> {
  const data = { name: '岚 ' + id, content: '灯塔守望', _cardId: '自定义原文字段' };
  return {
    id, title: data.name, schemaVersion: 1, cardType: 'character', data, storageLocation: 'local',
    contentDigest: await digestLocalCardPayloadV1(data), provenance: { kind: 'unsigned' },
    cloudRef: { cardId: 'cloud-origin', copiedAt: '2026-10-01T00:00:00Z' },
    createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z',
  };
}

function picker() {
  return {
    isOpen: true, selectedType: 'character', onClose: vi.fn(), onSelectCard: vi.fn(),
  } satisfies RpgLibraryProps['modal'];
}

describe('本机历练角色选取', () => {
  it('分页仅查询角色，索引不含正文，选中时复查摘要并保留本地身份', async () => {
    const a = await character('one');
    const b = await character('two');
    const call = vi.spyOn(bridge, 'mobile')
      .mockResolvedValueOnce({ items: [JSON.stringify(a)], nextCursor: 'second-page' })
      .mockResolvedValueOnce({ items: [JSON.stringify(b)] })
      .mockResolvedValueOnce({ record: JSON.stringify(b) });
    const modal = picker();
    const { signal } = new AbortController();
    const rows = await readCharacterIndex(signal);
    expect(rows.map(row => row.id)).toEqual(['one', 'two']);
    expect(rows[1]).not.toHaveProperty('data');
    expect(rows[1]).not.toHaveProperty('cloudRef');
    await selectCharacter(rows[1], modal, signal);
    expect(call.mock.calls).toEqual([
      ['cardList', { cardTypes: ['character'], limit: 30 }],
      ['cardList', { cardTypes: ['character'], limit: 30, cursor: 'second-page' }],
      ['cardGet', { id: 'two' }],
    ]);
    expect(modal.onSelectCard).toHaveBeenCalledWith(b.data, {
      selectionId: 'local:two', storageLocation: 'local', rawSourceData: b.data, signal,
    });
    expect(modal.onClose).toHaveBeenCalledOnce();
  });

  it('读取中关闭、移入回收站或换版时均不覆盖编辑中的资料', async () => {
    const row = await character('one');
    const updatedAt = '2026-10-02T00:00:00Z';
    const modal = picker();
    vi.spyOn(bridge, 'mobile')
      .mockResolvedValueOnce({ record: JSON.stringify(row) })
      .mockResolvedValueOnce({ record: JSON.stringify({ ...row, deletedAt: updatedAt }) })
      .mockResolvedValueOnce({ record: JSON.stringify({ ...row, updatedAt }) });
    const controller = new AbortController();
    const pending = selectCharacter(row, modal, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    for (let index = 0; index < 2; index++) {
      await expect(selectCharacter(row, modal, new AbortController().signal)).rejects.toThrow('已变更');
    }
    expect(modal.onSelectCard).not.toHaveBeenCalled();
    expect(modal.onClose).not.toHaveBeenCalled();
  });
});

const profile = {
  id: '414ef8cc-a345-4e0e-b71d-93604e9348c5', name: '本地服务', model: 'local',
  hasKey: false, baseUrl: 'http://127.0.0.1:8080/v1', allowPublicHttp: false,
};
const source = { name: '青岚', text: '用灯火点亮海面。' };
const draft = { style: 'weave', growth: 'balanced', curve: { start: 1, mid: -5, end: 0 },
  trait: '守护灯塔', caution: '', skills: [] };

function directReply(result: unknown) {
  const confirm = vi.fn(() => true);
  vi.stubGlobal('window', { confirm });
  let requestId: string;
  const call = vi.spyOn(bridge, 'mobile').mockImplementation(async (operation, payload) => {
    if (operation === 'directProfile') return { profile };
    if (operation === 'directStart' && payload && 'requestId' in payload) {
      requestId = String(payload.requestId);
      return { requestId };
    }
    if (operation === 'directPoll') return { requestId, status: 'completed', text: JSON.stringify(result) };
    throw new Error('非预期的原生调用');
  });
  return { confirm, call };
}

describe('历练 Direct 方案', () => {
  it('仅向已确认的连接发送审核过的名字和摘录，允许本机无密钥模型', async () => {
    const { confirm, call } = directReply(draft);
    const provider = createRpgProvider(profile);
    expect(provider.hosted).toBe(false);
    expect(provider.label).toContain('127.0.0.1:8080');
    expect(await provider.generate(source, new AbortController().signal)).toEqual(draft);
    expect(confirm).toHaveBeenCalledOnce();
    expect(call.mock.calls.map(([op]) => op)).toEqual(['directProfile', 'directStart', 'directPoll']);
    expect(call.mock.calls[1][1]).toEqual({
      profileId: profile.id, requestId: expect.any(String), messages: [
        { role: 'system', content: RPG_GENERATION_CONFIG.systemPrompt },
        { role: 'user', content: RPG_GENERATION_CONFIG.promptBuilder(source) },
      ],
    });
  });

  it('未配置、摘录夹带额外字段、预先取消或接收方变更都不发起生成', async () => {
    const { call, confirm } = directReply(draft);
    const signal = new AbortController().signal;
    const provider = createRpgProvider(profile);
    await expect(createRpgProvider(null).generate(source, signal)).rejects.toThrow('本地模板');
    const extra = { ...source, save: { note: '本机私有内容' } };
    await expect(provider.generate(extra, signal)).rejects.toThrow('重新核对');
    await expect(provider.generate(source, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' });
    expect(call).not.toHaveBeenCalled();
    await expect(createRpgProvider({ ...profile, id: 'old-profile' }).generate(source, signal)).rejects.toThrow('已更换');
    expect(call).toHaveBeenCalledOnce();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('模型返回的非法结构不会显示或保存未经验证的原文', async () => {
    const { call } = directReply({ ...draft, extra: 'private-model-output' });
    await expect(createRpgProvider(profile).generate(source, new AbortController().signal))
      .rejects.toThrow(/^成长方案格式校验失败，未写入本机存档。$/);
    expect(call).toHaveBeenCalledTimes(3);
  });

  it('拒绝没有原文依据的技能，不写存档或自动重试', async () => {
    const { call } = directReply({ ...draft, skills: [{
      name: '护盾', source: '不在原文', stage: 'early', effect: 'guard', rider: 'none',
      condition: 'any', lowHp: false, spend: 0, exhaust: false,
    }] });
    await expect(createRpgProvider(profile).generate(source, new AbortController().signal))
      .rejects.toThrow('未能核对原文');
    expect(call.mock.calls.map(([op]) => op)).toEqual(['directProfile', 'directStart', 'directPoll']);
  });
});
