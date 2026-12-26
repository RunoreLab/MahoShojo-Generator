// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  activeHero, emptyWorld, enlist, getPreset, parseWorld, startBattle, updateHero, type World,
} from '@mahoshojo/domain/rpg';
import type { RpgStorage } from '@mahoshojo/domain/rpg/storage';
import type { RpgDraft } from '@mahoshojo/contracts/rpg';
import { RpgPage, createRpgProtection, needsRpgGuard } from '../src/rpg';
import type { RpgSourcePanelProps, RpgProvider } from '../src/rpg/ports';

let root: Root;
let host: HTMLDivElement;
let hosted = true;
let protection = { current: createRpgProtection() };
const download = vi.fn();
const generate = vi.fn<RpgProvider['generate']>();
const draft: RpgDraft = {
  style: 'ember', growth: 'vitality', trait: '燃尽灯芯，留下余火。', caution: '',
  skills: [{ ...getPreset('M06').skills[1], name: '点灯', source: '灯芯', stage: 'early' }],
};
const source = { name: '行灯', content: '灯芯化为火焰', signature: 'secret', userAnswers: ['私有问卷'] };
function Panel({ onSelectCard, onProvider }: RpgSourcePanelProps) {
  useEffect(() => {
    onProvider({ label: '测试通道', hosted, generate });
    return () => onProvider(null);
  }, [onProvider]);
  return <button type="button" onClick={() => onSelectCard(source)}>载入行灯</button>;
}

function storageOf(initial?: World) {
  let document = initial ? JSON.stringify(initial) : null;
  let revision = initial ? 1 : 0;
  const storage = {
    read: vi.fn(async () => ({ revision, document })),
    write: vi.fn(async (expected: number, text: string) => {
      if (expected !== revision) throw new Error('版本冲突');
      document = text;
      return ++revision;
    }),
  };
  return { storage, read: () => parseWorld(document!) };
}
const mount = async (storage: RpgStorage) => {
  await act(async () => root.render(<RpgPage storage={storage} SourcePanel={Panel} download={download} protection={protection} />));
};
const button = (label: string) => {
  const match = Array.from(host.querySelectorAll('button')).find((b) =>
    b.textContent?.trim() === label || b.getAttribute('aria-label')?.startsWith(label + '，'));
  if (!match) throw new Error('未找到按钮 ' + label + '，页面内容 ' + host.textContent?.slice(0, 300));
  return match;
};
const click = async (label: string) => { await act(async () => button(label).click()); };
const readText = (label: string) => host.querySelector<HTMLInputElement>('[aria-label="' + label + '"]')!.value;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  protection = { current: createRpgProtection() };
  hosted = true;
  generate.mockReset().mockResolvedValue(draft);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('双端历练页面', () => {
  it('预设起步、逐回合续战、胜负结算、升级、重战全程无需模型', async () => {
    const { storage, read } = storageOf();
    await mount(storage);
    await click('以小锦开始初战');
    expect(button('返照').disabled).toBe(true);
    await click('普通攻击');
    expect(button('返照').disabled).toBe(false);
    await act(async () => root.render(null));
    await mount(storage);
    expect(host.textContent).toContain('第 2 / 18 回合');
    await click('返照');
    expect(activeHero(read())?.combat?.triggerCount).toBe(1);
    for (let i = 0; i < 16 && activeHero(read())?.combat; i++) {
      await click(button('强攻').disabled ? '普通攻击' : '强攻');
    }
    expect(activeHero(read())?.result?.outcome).toBe('win');
    expect(host.textContent).toContain('升至 2 级');
    await click('再战一次');
    await click('撤退');
    await click('确认撤退');
    await click('选择下一场');
    await click('成长');
    expect(host.textContent).toContain('魔力折射');
    await click('行囊');
    expect(host.textContent).toContain('金币不足');
    await click('战绩');
    expect(host.textContent).toContain('1 胜 0 负');
    expect(generate).not.toHaveBeenCalled();
    expect(needsRpgGuard(protection.current)).toBe(false);
  });
  it('能查阅首胜进度，切换筛选后只列出未战胜的预设', async () => {
    const fresh = enlist(emptyWorld(), getPreset('M03'), 'h', 1);
    const slot = activeHero(fresh)!;
    const { storage } = storageOf(updateHero(fresh, { ...slot, records: [
      { mode: 'duel', foeId: 'M03', name: '小锦', wins: 1, losses: 0, firstLevel: 1, fastest: 7, highest: 1 },
    ] }));
    await mount(storage);
    expect(host.textContent).toContain('还剩 24 位');
    expect(host.textContent).toContain('已胜');
    await act(async () => host.querySelector<HTMLInputElement>('[aria-label="只看未战胜的预设"]')!.click());
    expect(host.textContent).not.toContain('已胜');
    await click('战绩');
    expect(host.querySelector('progress[aria-label="预设首胜"]')?.getAttribute('value')).toBe('1');
  });
  it('预览资料，按玩家指令生成一次，已存的同卡对手直接复用', async () => {
    const { storage, read } = storageOf();
    await mount(storage);
    await click('导入角色卡');
    await click('载入行灯');
    expect(readText('角色名')).toBe('行灯');
    expect(readText('设定摘录')).toBe('灯芯化为火焰');
    expect(needsRpgGuard(protection.current)).toBe(true);
    expect(generate).not.toHaveBeenCalled();
    expect(host.textContent).toContain('站方还可能使用 AI 审核');
    await click('发送摘录并生成一次');
    expect(generate).toHaveBeenCalledWith({ name: '行灯', text: '灯芯化为火焰' }, expect.any(AbortSignal));
    expect(read().library[0]).toMatchObject({ name: '行灯', origin: 'ai' });
    expect(JSON.stringify(read())).not.toMatch(/secret|私有问卷/);
    await click('使用方案并开始初战');
    await click('撤退');
    await click('确认撤退');
    await click('选择下一场');
    await click('导入角色卡');
    await click('载入行灯');
    expect(host.textContent).toContain('直接复用');
    await click('选为对手');
    await click('挑战行灯');
    expect(activeHero(read())?.combat?.foe.id).toBe(activeHero(read())?.card.id);
    expect(generate).toHaveBeenCalledTimes(1);
  });
  it('桌面直连只展示实际发送路径，未确认前不调用模型', async () => {
    hosted = false;
    await mount(storageOf().storage);
    await click('导入角色卡');
    await click('载入行灯');
    expect(host.textContent).toContain('桌面端将资料直接交给所选服务');
    expect(host.textContent).not.toContain('站方还可能使用 AI 审核');
    expect(generate).not.toHaveBeenCalled();
  });

  it('停止等待保留编辑内容，取消后使用本地模板不会重放', async () => {
    const { storage, read } = storageOf();
    generate.mockImplementation((_source, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    await mount(storage);
    await click('导入角色卡');
    await click('载入行灯');
    await act(async () => { const send = button('发送摘录并生成一次'); send.click(); send.click(); });
    expect(protection.current.generating).toBe(true);
    await click('停止等待');
    expect(host.textContent).toContain('重复计费');
    expect(readText('设定摘录')).toBe(source.content);
    expect(protection.current.generating).toBe(false);
    await click('本地模板');
    await click('使用方案并开始初战');
    expect(generate).toHaveBeenCalledTimes(1);
    expect(read().library[0].origin).toBe('manual');
  });

  it('写入失败暂停操作，允许导出和重试，不会重发生成请求', async () => {
    const { storage, read } = storageOf();
    storage.write.mockRejectedValueOnce(new Error('版本冲突'));
    await mount(storage);
    await click('导入角色卡');
    await click('载入行灯');
    await click('发送摘录并生成一次');
    expect(host.textContent).toContain('版本冲突');
    expect(needsRpgGuard(protection.current)).toBe(true);
    await click('导出未保存进度');
    expect(parseWorld(download.mock.calls[0][1]).library[0].name).toBe('行灯');
    await click('重试保存');
    expect(generate).toHaveBeenCalledTimes(1);
    expect(read().library).toHaveLength(1);
    expect(readText('角色名')).toBe(source.name);
    expect(readText('设定摘录')).toBe(source.content);
    expect(button('使用方案并开始初战').disabled).toBe(false);
    expect(needsRpgGuard(protection.current)).toBe(false);
  });
  it('已获得生成结果、写入尚未确认时，键盘或脚本也不能重复生成', async () => {
    const { storage } = storageOf();
    let finish!: (value: number) => void;
    storage.write.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await mount(storage);
    await click('导入角色卡');
    await click('载入行灯');
    await click('发送摘录并生成一次');
    expect(protection.current.writing).toBe(true);
    await click('发送摘录并生成一次');
    await act(async () => finish(1));
    expect(generate).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain('直接复用');
  });
  it('同一渲染的两次点击只能结算一次，未确认写入时离开保护有效', async () => {
    const fresh = enlist(emptyWorld(), getPreset('M03'), 'h', 1);
    const h = startBattle(activeHero(fresh)!, { mode: 'tutorial' });
    const { storage } = storageOf(updateHero(fresh, { ...h, combat: { ...h.combat!, enemyHp: 1 } }));
    let finish!: (value: number) => void;
    storage.write.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await mount(storage);
    await act(async () => { const atk = button('普通攻击'); atk.click(); atk.click(); });
    expect(protection.current.writing).toBe(true);
    expect(storage.write).toHaveBeenCalledTimes(1);
    await act(async () => finish(2));
    expect(host.textContent).toContain('经验 +100');
    expect(protection.current.writing).toBe(false);
  });
  it('旧版存档绝不自动覆盖，导出供恢复', async () => {
    const { storage } = storageOf();
    storage.read.mockResolvedValueOnce({ revision: 1, document: '{"format":"v9"}' });
    await mount(storage);
    expect(host.textContent).toContain('停止写入');
    await click('导出原始存档');
    expect(download).toHaveBeenCalledWith('MahoShojo-RPG-recovery.json', '{"format":"v9"}');
    expect(storage.write).not.toHaveBeenCalled();
  });
});
