// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  activeHero, deckFor, emptyWorld, enlist, getPreset, learnedCards, LESSON_PRICE, parseWorld, prepareDeck,
  type DeckAction, type Hero,
} from '@mahoshojo/domain/rpg';
import { DeckLessons, DeckView } from '../src/rpg/DeckView';

let root: Root;
let host: HTMLDivElement;
let hero: Hero;

function render(foeId?: string) {
  const change = (action: DeckAction) => {
    hero = prepareDeck(hero, action);
    render(foeId);
  };
  root.render(foeId ? <DeckLessons hero={hero} foeId={foeId} change={change} /> : <DeckView hero={hero} change={change} />);
}

function button(name: string) {
  const match = [...document.querySelectorAll('button')].find(b =>
    b.textContent?.trim() === name || b.getAttribute('aria-label')?.startsWith(name));
  if (!match) throw new Error('缺少按钮 ' + name);
  return match;
}

async function click(name: string) {
  await act(async () => button(name).click());
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  hero = activeHero(enlist(emptyWorld(), getPreset('M03'), 'solo', 42))!;
  hero.records = [{ mode: 'duel', foeId: 'M01', name: '翠雀', wins: 1, losses: 0, firstLevel: 1, highest: 1, fastest: 7 }];
  hero.coins = LESSON_PRICE;
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe('牌组编排与战后借招', () => {
  it('首胜择一并恢复到牌组后，只能换入自由位，重复牌有说明，恢复推荐会保留已学技巧', async () => {
    await act(async () => render('M01'));
    expect(host.textContent).toContain('免费任选一项');
    await click('学习丝线束缚');
    expect(host.textContent).toContain('再战胜该对手 2 次');
    expect(hero.coins).toBe(LESSON_PRICE);
    hero = activeHero(parseWorld(JSON.stringify({ ...emptyWorld(), activeId: hero.id, heroes: [hero] })))!;
    await act(async () => render());
    expect(host.querySelectorAll('[aria-haspopup="dialog"]')).toHaveLength(12);
    await click('牌组 8 ·');
    expect(document.querySelector('[aria-label^="换入丝线束缚"]')).toBeNull();
    expect(button('换入凝神').disabled).toBe(true);
    expect(button('换入凝神').textContent).toContain('5 级解锁');
    await click('关闭对话框');
    await click('牌组 11 ·');
    await click('换入丝线束缚');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(deckFor(hero)[10]).toMatchObject({ name: '丝线束缚', borrowed: 'weave' });
    await click('牌组 12 ·');
    expect(button('换入丝线束缚').disabled).toBe(true);
    await click('关闭对话框');
    vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    await click('恢复推荐');
    expect(deckFor(hero)[10].borrowed).toBe('weave');
    await click('恢复推荐');
    expect(deckFor(hero)[10].kind).toBe('pierce');
    expect(learnedCards(hero)).toHaveLength(1);
  });

  it('按牌面统计交锋加成，提示唯一的克制牌，允许主动舍弃并恢复', async () => {
    await act(async () => render());
    expect(host.textContent).toContain('对近攻 3 张');
    expect(host.textContent).toContain('对魔法 4 张');
    expect(host.textContent).toContain('对防守 1 张');
    await click('学习丝线束缚');
    await click('牌组 8 ·');
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('唯一');
    await click('关闭对话框');
    await click('牌组 11 ·');
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('「穿刺」是牌组中唯一对防守 +2 的牌');
    await click('换入丝线束缚');
    expect(host.textContent).toContain('对防守 0 张');
    await click('牌组 11 ·');
    await click('换入穿刺');
    expect(host.textContent).toContain('对防守 1 张');
  });

  it('战后花金币学习前可取消，确认只扣一次，金币不足时保留重战说明', async () => {
    await act(async () => render('M01'));
    await click('学习杰作编织');
    await click('学习丝线束缚');
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('还剩 0 金币');
    await click('取消');
    expect(hero.coins).toBe(LESSON_PRICE);
    expect(learnedCards(hero)).toHaveLength(1);
    await click('学习丝线束缚');
    await click('确认花费 ' + LESSON_PRICE + ' 金币');
    expect(hero.coins).toBe(0);
    expect(learnedCards(hero)).toHaveLength(2);
    expect(button('学习奇境·同命').disabled).toBe(true);
    expect(host.textContent).toContain('再战胜该对手 2 次');
    hero.records[0].wins = 3;
    await act(async () => render('M01'));
    await click('学习奇境·同命');
    expect(host.textContent).toContain('已学 3 / 3');
    expect(host.querySelectorAll('button')).toHaveLength(0);
  });

  it('自由位可按借招来源筛选，换入前能分辨不同对手', async () => {
    hero.records.push({ ...hero.records[0], foeId: 'M04', name: '薄雪' });
    await act(async () => render());
    await click('学习丝线束缚');
    const field = host.querySelector('select')!;
    await act(async () => {
      field.value = 'M04';
      field.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await click('学习天音·共振');
    await click('牌组 11 ·');
    const search = document.querySelector<HTMLInputElement>('[aria-label="筛选换入的牌"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, '薄雪');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(document.querySelectorAll('[aria-label^="换入"]')).toHaveLength(1);
    await click('换入天音·共振，来自薄雪');
    expect(deckFor(hero)[10].source).toBe('薄雪');
  });

  it('可以查看基础牌插图与攻防信息但不能替换，未获胜的对手不提供战后学习', async () => {
    await act(async () => render('M04'));
    expect(host.textContent).toBe('');
    await act(async () => render());
    await click('牌组 1 ·');
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain('基础牌固定保留');
    expect(dialog.textContent).toContain('对近攻 +2');
    expect(dialog.querySelector('[aria-label^="换入"]')).toBeNull();
    expect(button('更换截击的插图')).toBeDefined();
  });
});
