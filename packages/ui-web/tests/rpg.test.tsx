// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  activeHero, emptyWorld, enlist, generatedCard, getPreset, parseWorld, remember, startBattle, updateHero, type World,
} from '@mahoshojo/domain/rpg';
import type { RpgStorage } from '@mahoshojo/domain/rpg/storage';
import type { RpgDraft } from '@mahoshojo/contracts/rpg';
import { RpgPage, createRpgProtection, needsRpgGuard } from '../src/rpg';
import type { RandomCharacterReader, RpgLibraryProps, RpgSourcePanelProps, RpgProvider } from '../src/rpg/ports';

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
const readRandom = vi.fn<RandomCharacterReader>();
let modal: RpgLibraryProps['modal'];
function Library(props: RpgLibraryProps) {
  modal = props.modal;
  return <>{props.children(readRandom)}</>;
}
function Panel({ onProvider, showAvailability }: RpgSourcePanelProps) {
  useEffect(() => {
    onProvider({ label: '测试通道', hosted, generate });
    return () => onProvider(null);
  }, [onProvider]);
  return <input aria-label="模型连接" data-availability={showAvailability} />;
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
  await act(async () => root.render(<RpgPage storage={storage} Library={Library} SourcePanel={Panel} download={download} protection={protection} />));
};
const button = (label: string) => {
  const match = Array.from(host.querySelectorAll('button')).find((b) =>
    b.textContent?.trim() === label || b.getAttribute('aria-label')?.startsWith(label + '，') || b.getAttribute('aria-label')?.startsWith(label + ' · '));
  if (!match) throw new Error('未找到按钮 ' + label + '，页面内容 ' + host.textContent?.slice(0, 300));
  return match;
};
const click = async (label: string) => { await act(async () => button(label).click()); };
const selectCard = async () => {
  await click('浏览本机角色库');
  await act(async () => {
    modal.onSelectCard!({ _cardId: 'private' }, { selectionId: 'local:1', storageLocation: 'local', rawSourceData: source });
    modal.onClose();
  });
};
const section = (name: string) => [...host.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')].find(b => b.textContent?.includes(name))!;
const fill = async (label: string, text: string) => {
  const node = host.querySelector<HTMLInputElement | HTMLTextAreaElement>('[aria-label="' + label + '"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), 'value')!.set!.call(node, text);
    node.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const readText = (label: string) => host.querySelector<HTMLInputElement>('[aria-label="' + label + '"]')!.value;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  protection = { current: createRpgProtection() };
  hosted = true;
  generate.mockReset().mockResolvedValue(draft);
  readRandom.mockReset().mockResolvedValue(source);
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
    expect(button('确认出牌').disabled).toBe(true);
    const play = async (...labels: string[]) => {
      for (const label of labels) await click(label);
      expect(button('确认出牌').disabled).toBe(false);
      await click('确认出牌');
    };
    await play('手牌 1', '对位 1', '手牌 2', '对位 2', '手牌 4', '留到下回合');
    const piles = activeHero(read())!.combat!.cards!;
    expect(piles.hand[0]).toBe(9);
    await act(async () => root.render(null));
    await mount(storage);
    expect(host.textContent).toContain('第 2 / 18 回合');
    expect(button('手牌 1').textContent).toContain('强攻');
    await play('手牌 2', '转为返照', '对位 1', '手牌 1', '直击本体');
    expect(activeHero(read())?.combat?.triggerCount).toBe(1);
    for (let i = 0; i < 16 && activeHero(read())?.combat; i++) {
      await play('手牌 1', '对位 1', '手牌 2', '直击本体');
    }
    expect(activeHero(read())?.result?.outcome).toBe('win');
    expect(host.textContent).toContain('升至 2 级');
    await click('再战一次');
    await click('撤退');
    await click('确认撤退');
    await click('选择下一场');
    await click('牌组');
    expect(host.querySelectorAll('button[aria-label^=牌组]')).toHaveLength(12);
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
  it('复用竞技场分区，在线和本机卡库均为单选，折叠保留输入并按需读取模型可用性', async () => {
    const { storage } = storageOf();
    await mount(storage);
    await click('导入角色卡');
    for (const title of ['在线角色库 / 随机匹配', '本地导入（上传 / 粘贴）', '检查或填写资料', '成长方案']) {
      expect(section(title).getAttribute('aria-expanded')).toBe('true');
      expect(section(title).querySelectorAll('svg')).toHaveLength(2);
    }
    const settings = section('模型与凭据');
    const connection = host.querySelector<HTMLInputElement>('[aria-label="模型连接"]')!;
    expect(settings.getAttribute('aria-expanded')).toBe('false');
    expect(connection.dataset.availability).toBe('false');
    await act(async () => settings.click());
    await fill('模型连接', '测试连接');
    expect(connection.dataset.availability).toBe('true');
    await act(async () => settings.click());
    await act(async () => settings.click());
    expect(readText('模型连接')).toBe('测试连接');
    await click('浏览在线角色库');
    expect(modal).toMatchObject({ isOpen: true, initialTab: 'public', selectionMode: 'single', selectedType: 'character', allowDeckImport: false });
    const controller = new AbortController();
    controller.abort();
    expect(modal.onSelectCard!({}, { selectionId: 'cloud:1', storageLocation: 'cloud', signal: controller.signal, rawSourceData: source })).toBe(false);
    expect(readText('角色名')).toBe('');
    await act(async () => modal.onClose());
    await click('浏览本机角色库');
    expect(modal.initialTab).toBe('local');
    await act(async () => modal.onClose());
    expect(generate).not.toHaveBeenCalled();
    expect(readRandom).not.toHaveBeenCalled();
    expect(storage.write).not.toHaveBeenCalled();
  });
  it('单卡粘贴失败保留草稿和离开保护，导入后展开资料，仅将玩家选取的自定义设定加入摘录', async () => {
    const { storage, read } = storageOf();
    await mount(storage);
    await click('导入角色卡');
    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    expect(input.multiple).toBe(false);
    await click('展开角色粘贴区域（手机端推荐）');
    await fill('粘贴角色卡 JSON', '{');
    await click('从文本添加角色');
    expect(host.textContent).toContain('请检查 JSON 格式');
    expect(readText('粘贴角色卡 JSON')).toBe('{');
    expect(needsRpgGuard(protection.current)).toBe(true);
    await act(async () => section('本地导入').click());
    await act(async () => section('本地导入').click());
    expect(readText('粘贴角色卡 JSON')).toBe('{');
    await fill('粘贴角色卡 JSON', '[{},{}]');
    await click('从文本添加角色');
    expect(readText('粘贴角色卡 JSON')).toBe('[{},{}]');
    await fill('粘贴角色卡 JSON', JSON.stringify({
      name: '远灯', templateId: '通用角色', arena_history: ['历史记录'],
      userAnswers: { 能力体系: { 技能: '灯芯可以燃烧', 代价: '消耗油脂' }, 角色介绍: '不想发送的背景' },
    }));
    await act(async () => section('检查或填写资料').click());
    await click('从文本添加角色');
    expect(section('检查或填写资料').getAttribute('aria-expanded')).toBe('true');
    expect(readText('粘贴角色卡 JSON')).toBe('');
    expect(readText('角色名')).toBe('远灯');
    expect(readText('设定摘录')).toBe('');
    expect(host.textContent).toContain('发现自定义设定');
    expect(host.textContent).not.toContain('历史记录');
    expect(button('发送摘录并生成一次').disabled).toBe(true);
    expect(generate).not.toHaveBeenCalled();
    await fill('搜索自定义设定', '灯芯');
    await click('加入摘录');
    const excerpt = readText('设定摘录');
    expect(excerpt).toContain('灯芯可以燃烧');
    expect(excerpt).toContain('消耗油脂');
    expect(excerpt).not.toContain('不想发送的背景');
    await act(async () => section('检查或填写资料').click());
    expect(section('检查或填写资料').textContent).toContain('自定义设定 2 条');
    await click('发送摘录并生成一次');
    expect(generate).toHaveBeenCalledWith({ name: '远灯', text: excerpt }, expect.any(AbortSignal));
    expect(JSON.stringify(read())).not.toMatch(/历史记录|不想发送的背景/);
  });
  it('换卡后清空同名条目的筛选条件，默认只加入推荐资料并等待确认发送', async () => {
    await mount(storageOf().storage);
    await click('导入角色卡');
    readRandom.mockResolvedValueOnce({ name: '灯一', 能力: '点灯芯', 背景: '旧背景' })
      .mockResolvedValueOnce({ name: '灯二', 能力: '点灯芯', 背景: '新背景', 备注: '手写笔记' });
    await click('随机匹配角色');
    await fill('搜索自定义设定', '旧背景');
    await click('随机匹配角色');
    expect(readText('搜索自定义设定')).toBe('');
    expect(host.textContent).toContain('新背景');
    await click('加入推荐项 · 1 条');
    expect(readText('设定摘录')).toBe('能力 · 点灯芯');
    expect(generate).not.toHaveBeenCalled();
    await click('发送摘录并生成一次');
    expect(generate).toHaveBeenCalledWith({ name: '灯二', text: '能力 · 点灯芯' }, expect.any(AbortSignal));
  });
  it('随机匹配和粘贴共用原文处理，手写时丢弃晚到响应，切换后清理上一张卡的候选字段', async () => {
    await mount(storageOf().storage);
    await click('导入角色卡');
    readRandom.mockResolvedValueOnce({ name: '归鸟', userAnswers: { 技能: '回旋' } });
    await click('随机匹配角色');
    expect(readText('角色名')).toBe('归鸟');
    expect(host.textContent).toContain('回旋');
    let finish!: (raw: unknown) => void;
    readRandom.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await click('随机匹配角色');
    const signal = readRandom.mock.calls.at(-1)![0];
    expect(button('匹配中...').disabled).toBe(true);
    await fill('角色名', '手写角色');
    expect(signal.aborted).toBe(true);
    await act(async () => finish(source));
    expect(readText('角色名')).toBe('手写角色');
    await click('随机匹配角色');
    expect(readText('角色名')).toBe(source.name);
    expect(readText('设定摘录')).toBe(source.content);
    expect(host.textContent).not.toContain('回旋');
    expect(generate).not.toHaveBeenCalled();
  });
  it('随机匹配失败保留资料，转向粘贴或离开时取消在途读取', async () => {
    await mount(storageOf().storage);
    await click('导入角色卡');
    await selectCard();
    readRandom.mockRejectedValueOnce(new Error('当前没有公开角色'));
    await click('随机匹配角色');
    expect(host.textContent).toContain('当前没有公开角色');
    expect(readText('设定摘录')).toBe(source.content);
    readRandom.mockImplementation(() => new Promise(() => {}));
    await click('随机匹配角色');
    const first = readRandom.mock.calls.at(-1)![0];
    await click('展开角色粘贴区域（手机端推荐）');
    await fill('粘贴角色卡 JSON', '{}');
    expect(first.aborted).toBe(true);
    await click('随机匹配角色');
    const second = readRandom.mock.calls.at(-1)![0];
    await act(async () => root.render(null));
    expect(second.aborted).toBe(true);
    expect(generate).not.toHaveBeenCalled();
  });
  it('上传保留自定义设定，切换到卡库后忽略上次未完成的读取，拒绝过大的文件', async () => {
    await mount(storageOf().storage);
    await click('导入角色卡');
    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    const upload = async (file: Pick<File, 'size' | 'text'>) => {
      Object.defineProperty(input, 'files', { value: [file], configurable: true });
      await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    };
    const text = vi.fn(async () => JSON.stringify({ name: '提灯', userAnswers: { 能力体系: { 代价: '一滴灯油' } } }));
    await upload({ size: 2097153, text });
    expect(text).not.toHaveBeenCalled();
    expect(host.textContent).toContain('超过 2 MiB');
    await upload({ size: 120, text });
    expect(readText('角色名')).toBe('提灯');
    expect(host.textContent).toContain('一滴灯油');
    let finish!: (raw: string) => void;
    await upload({ size: 120, text: () => new Promise(resolve => { finish = resolve; }) });
    await selectCard();
    await act(async () => finish(await text()));
    expect(readText('角色名')).toBe(source.name);
    expect(generate).not.toHaveBeenCalled();
  });
  it('预览资料，按玩家指令生成一次，已存的同卡对手直接复用', async () => {
    const { storage, read } = storageOf();
    await mount(storage);
    await click('导入角色卡');
    await selectCard();
    expect(readText('角色名')).toBe('行灯');
    expect(readText('设定摘录')).toBe('灯芯化为火焰');
    expect(needsRpgGuard(protection.current)).toBe(true);
    expect(generate).not.toHaveBeenCalled();
    expect(host.textContent).toContain('站方还可能使用 AI 审核');
    await click('发送摘录并生成一次');
    expect(generate).toHaveBeenCalledWith({ name: '行灯', text: '灯芯化为火焰' }, expect.any(AbortSignal));
    expect(host.textContent).toContain('这次生成仅返回了旧版方案');
    expect(host.textContent).not.toContain('不消耗模型额度');
    expect(read().library[0]).toMatchObject({ name: '行灯', origin: 'ai' });
    expect(JSON.stringify(read())).not.toMatch(/secret|私有问卷/);
    await click('使用方案并开始初战');
    await click('撤退');
    await click('确认撤退');
    await click('选择下一场');
    await click('导入角色卡');
    await selectCard();
    expect(host.textContent).toContain('直接复用');
    await click('选为对手');
    await click('挑战行灯');
    expect(activeHero(read())?.combat?.foe.id).toBe(activeHero(read())?.card.id);
    expect(generate).toHaveBeenCalledTimes(1);
  });
  it('默认复用旧版方案，确认升级才请求，保留原方案并优先使用新版', async () => {
    const original = generatedCard({ name: source.name, text: source.content }, draft);
    const { storage, read } = storageOf(remember(emptyWorld(), original));
    await mount(storage);
    await click('导入角色卡');
    await selectCard();
    expect(host.textContent).toContain('本机已有旧版方案');
    expect(host.textContent).not.toContain('发送摘录并生成一次');
    expect(button('使用方案并开始初战').disabled).toBe(false);
    await click('查看新版提炼选项');
    await click('返回旧版方案');
    expect(generate).not.toHaveBeenCalled();
    await click('查看新版提炼选项');
    await click('发送摘录并生成一次');
    expect(host.textContent).toContain('已保留原方案');
    expect(storage.write).not.toHaveBeenCalled();
    expect(generate).toHaveBeenCalledTimes(1);
    generate.mockResolvedValueOnce({ ...draft, curve: { start: -5, mid: 0, end: 4 } });
    await click('查看新版提炼选项');
    await click('发送摘录并生成一次');
    expect(host.textContent).toContain('下次可直接复用，无需再次调用模型');
    expect(host.textContent).not.toContain('这次生成仅返回了旧版方案');
    expect(read().library).toHaveLength(2);
    expect(read().library[1]).toEqual(original);
    await selectCard();
    expect(host.textContent).not.toContain('查看新版提炼选项');
    expect(host.textContent).toContain('坚韧 5');
    await click('使用方案并开始初战');
    expect(activeHero(read())?.card).toEqual(read().library[0]);
    expect(generate).toHaveBeenCalledTimes(2);
  });
  it('桌面直连只展示实际发送路径，未确认前不调用模型', async () => {
    hosted = false;
    await mount(storageOf().storage);
    await click('导入角色卡');
    await selectCard();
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
    await selectCard();
    await act(async () => { const send = button('发送摘录并生成一次'); send.click(); send.click(); });
    expect(protection.current.generating).toBe(true);
    expect(section('成长方案').disabled).toBe(true);
    expect(button('随机匹配角色').disabled).toBe(true);
    expect(modal.onSelectCard!({}, { selectionId: 'cloud:1', storageLocation: 'cloud', rawSourceData: source })).toBe(false);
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
    await selectCard();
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
    await selectCard();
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
  it('旧版战斗按原规则结算，界面可直接进入牌组并导出新版文件', async () => {
    const fresh = enlist(emptyWorld(), getPreset('M03'), 'h', 1);
    const h = startBattle(activeHero(fresh)!, { mode: 'tutorial' });
    const { storage, read } = storageOf(updateHero(fresh, { ...h, combat: { ...h.combat!, enemyHp: 1 } }));
    await mount(storage);
    expect(host.textContent).toContain('本场沿用单行动规则');
    await click('普通攻击');
    await click('调整牌组');
    expect(host.textContent).toContain('出战牌组');
    await click('管理存档');
    await click('导出历练存档');
    expect(download).toHaveBeenCalledWith('MahoShojo-RPG-v2.json', JSON.stringify(read()));
  });

  it('首次保存前保留旧档原文，写入失败还能导出，保存成功后才收起提示', async () => {
    const fresh = enlist(emptyWorld(), getPreset('M03'), 'h', 1);
    const battle = startBattle(activeHero(fresh)!, { mode: 'tutorial' });
    const old = JSON.stringify({ ...updateHero(fresh, battle), format: 'mahoshojo.rpg.v1', rules: 1 }, null, 2);
    const { storage, read } = storageOf();
    storage.read.mockResolvedValueOnce({ document: old, revision: 0 });
    storage.write.mockRejectedValueOnce(new Error('写入失败'));
    await mount(storage);
    expect(storage.write).not.toHaveBeenCalled();
    await click('导出旧版备份');
    expect(download).toHaveBeenCalledWith('MahoShojo-RPG-v1.json', old);
    await click('普通攻击');
    expect(host.textContent).toContain('导出旧版备份');
    await click('重试保存');
    expect(host.textContent).not.toContain('导出旧版备份');
    expect(read().format).toBe('mahoshojo.rpg.v2');
    expect(activeHero(read())!.combat!.cards).toBeUndefined();
    await click('撤退');
    await click('确认撤退');
    await click('再战一次');
    expect(activeHero(read())!.combat!.cards!.hand).toHaveLength(4);
  });

  it('未知版本的存档绝不自动覆盖，导出供恢复', async () => {
    const { storage } = storageOf();
    storage.read.mockResolvedValueOnce({ revision: 1, document: '{"format":"v9"}' });
    await mount(storage);
    expect(host.textContent).toContain('停止写入');
    await click('导出原始存档');
    expect(download).toHaveBeenCalledWith('MahoShojo-RPG-recovery.json', '{"format":"v9"}');
    expect(storage.write).not.toHaveBeenCalled();
  });
});
