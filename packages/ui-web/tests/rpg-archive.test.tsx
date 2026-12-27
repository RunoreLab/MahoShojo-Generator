// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RPG_STORAGE_MAX_BYTES } from '@mahoshojo/contracts/rpg';
import {
  activeHero, emptyWorld, enlist, getPreset, manualCard, MAX_CARDS, MAX_HEROES, parseWorld, playTurn, startBattle,
  type Hero, type World,
} from '@mahoshojo/domain/rpg';
import { createRpgProtection, RpgPage } from '../src/rpg';

const slot = (id: string, preset = 'M03') => startBattle(
  activeHero(enlist(emptyWorld(), getPreset(preset), id, 42))!, { mode: 'tutorial' },
);
const world = (...heroes: Hero[]): World => ({ ...emptyWorld(), heroes, activeId: heroes[0]?.id ?? null });
const next = (hero: Hero) => playTurn(hero, 'basic');
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
let root: Root;
let host: HTMLDivElement;

async function open(initial: World) {
  let saved = JSON.stringify(initial);
  const write = vi.fn(async (revision: number, document: string) => {
    saved = document;
    return revision + 1;
  });
  const storage = { read: async () => ({ revision: 1, document: saved }), write };
  await act(async () => root.render(<RpgPage storage={storage} protection={{ current: createRpgProtection() }}
    Library={() => null} SourcePanel={() => null} download={vi.fn()} />));
  await click('管理存档');
  return { write, read: () => parseWorld(saved) };
}

const button = (label: string) => Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)!;
const boxes = () => Array.from(host.querySelectorAll<HTMLInputElement>('input[type=checkbox]'));
async function click(label: string) { await act(async () => button(label).click()); }
async function toggle(index = 0) { await act(async () => boxes()[index].click()); }
async function select(content: Uint8Array, size = content.byteLength, load = async () => content.buffer) {
  const field = host.querySelector<HTMLInputElement>('[aria-label="导入历练存档 JSON"]')!;
  Object.defineProperty(field, 'files', { configurable: true, value: [{ size, arrayBuffer: load }] });
  await act(async () => { field.dispatchEvent(new Event('change', { bubbles: true })); });
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('历练存档冲突与恢复', () => {
  it('同编号只为不同进度提供副本，确认前不写入，原角色和当前选择不变', async () => {
    const a = slot('a');
    const b = slot('b', 'M06');
    const backup = next(a);
    const { write, read } = await open(world(a, b));
    const reordered = Object.fromEntries(Object.entries(b).reverse()) as Hero;
    await select(bytes(world(backup, reordered)));
    expect(boxes()).toHaveLength(1);
    expect(boxes()[0].checked).toBe(false);
    expect(button('确认合并').disabled).toBe(true);
    const label = boxes()[0].closest('label')!.textContent;
    expect(label).toContain('本机 · ' + a.card.name + ' · 1 级 · 第 1 回合');
    expect(label).toContain('文件 · ' + a.card.name + ' · 1 级 · 第 2 回合');
    await toggle();
    expect(host.textContent).toContain('即将新增 1 名角色');
    expect(write).not.toHaveBeenCalled();
    await click('确认合并');
    expect(write).toHaveBeenCalledTimes(1);
    const restored = read();
    expect(restored.activeId).toBe(a.id);
    expect(restored.heroes.slice(0, 2)).toEqual([a, b]);
    expect(restored.heroes[2]).toEqual({ ...backup, id: expect.stringMatching(/^[a-f0-9]{32}$/) });
    expect(host.textContent).toContain('已另存 1 份角色副本');
  });

  it('确认时只追加所选副本，换文件、取消导入都会清除旧选择', async () => {
    const a = slot('a');
    const b = slot('b', 'M06');
    const c = slot('c');
    const file = bytes(world(next(a), next(b), c));
    const { write, read } = await open(world(a, b));
    await select(file);
    await toggle();
    await select(file);
    expect(boxes().every((box) => !box.checked)).toBe(true);
    await toggle(1);
    await click('取消导入');
    expect(write).not.toHaveBeenCalled();
    await select(file);
    expect(boxes().every((box) => !box.checked)).toBe(true);
    await toggle(1);
    await click('确认合并');
    expect(read().heroes).toEqual([a, b, c, { ...next(b), id: expect.any(String) }]);
  });

  it('在无 randomUUID 的 HTTP 环境避开本地、文件和本次其他副本编号，重试沿用同一份文档', async () => {
    const a = slot('00'.repeat(16));
    const b = slot('01'.repeat(16));
    const c = slot('02'.repeat(16));
    const { write, read } = await open(world(a, b));
    const values = [0, 2, 3, 3, 4];
    const getRandomValues = vi.fn((data: Uint8Array) => data.fill(values.shift()!));
    vi.stubGlobal('crypto', { getRandomValues });
    await select(bytes(world(next(a), next(b), c)));
    await toggle();
    await toggle(1);
    write.mockRejectedValueOnce(new Error('本机存储暂时不可用'));
    await click('确认合并');
    expect(read().heroes).toEqual([a, b]);
    await click('重试保存');
    expect(write.mock.calls[1]).toEqual(write.mock.calls[0]);
    expect(getRandomValues).toHaveBeenCalledTimes(5);
    expect(read().heroes.map((h) => h.id)).toEqual([a.id, b.id, c.id, '03'.repeat(16), '04'.repeat(16)]);
  });

  it('随机源连续碰撞时停止并提示，绝不替换本机角色', async () => {
    const a = slot('00'.repeat(16));
    const { write } = await open(world(a));
    vi.stubGlobal('crypto', { getRandomValues: (data: Uint8Array) => data.fill(0) });
    await select(bytes(world(next(a))));
    await toggle();
    await click('确认合并');
    expect(host.textContent).toContain('无法生成独立的角色编号');
    expect(write).not.toHaveBeenCalled();
  });

  it('按所选副本和新方案计算容量，角色正好满额时仍可确认', async () => {
    const heroes = Array.from({ length: MAX_HEROES - 1 }, (_, i) => slot('h' + i));
    const initial = world(...heroes);
    const card = (name: string) => manualCard({ name, text: name }, 'mirror', 'balanced');
    initial.library = Array.from({ length: MAX_CARDS }, (_, i) => card('卡' + i));
    const { write, read } = await open(initial);
    await select(bytes({ ...emptyWorld(), library: [card('新卡')] }));
    expect(button('确认合并').disabled).toBe(true);
    await select(bytes(world(next(heroes[0]), next(heroes[1]))));
    await toggle();
    await toggle(1);
    expect(host.textContent).toContain('超过本机容量');
    expect(button('确认合并').disabled).toBe(true);
    expect(write).not.toHaveBeenCalled();
    await toggle();
    expect(button('确认合并').disabled).toBe(false);
    await click('确认合并');
    expect(read().heroes).toHaveLength(MAX_HEROES);
  });

  it('拒绝损坏、未知版本、非法 UTF-8、超限文件，并忽略迟到的旧预览', async () => {
    const { write } = await open(world(slot('a')));
    const b = slot('b');
    const invalidUtf8 = bytes(world({ ...b, card: { ...b.card, trait: '~' } }));
    invalidUtf8[invalidUtf8.indexOf(0x7e)] = 0xff;
    await select(invalidUtf8);
    expect(host.textContent).toContain('UTF-8');
    for (const invalid of [bytes({ ...world(b), rules: 99 }), bytes(world(b, b)), bytes(world(b)).slice(0, -1)]) {
      await select(bytes(world(b)));
      expect(button('确认合并')).toBeTruthy();
      await select(invalid);
      expect(host.querySelector('[role="alert"]')).toBeTruthy();
      expect(button('确认合并')).toBeUndefined();
    }
    const body = bytes(world(b));
    let finish!: (buffer: ArrayBuffer) => void;
    const delayed = new Promise<ArrayBuffer>((resolve) => { finish = resolve; });
    await select(body, body.length, () => delayed);
    const load = vi.fn(async () => body.buffer);
    await select(body, RPG_STORAGE_MAX_BYTES + 1, load);
    expect(load).not.toHaveBeenCalled();
    await act(async () => finish(body.buffer));
    expect(host.textContent).toContain('不能超过 4 MiB');
    expect(button('确认合并')).toBeUndefined();
    expect(write).not.toHaveBeenCalled();
  });
});
