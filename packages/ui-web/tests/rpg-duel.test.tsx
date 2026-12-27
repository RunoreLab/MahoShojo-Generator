// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  activeHero, cardBonuses, cardTable, emptyWorld, enlist, getPreset, playCards, previewPlan, ROUND_LIMIT, startDuel, type CardPlan, type Hero,
} from '@mahoshojo/domain/rpg';
import { DuelView } from '../src/rpg/DuelView';
import { HandCard } from '../src/rpg/DuelCard';

const base = () => activeHero(enlist(emptyWorld(), getPreset('M03'), 'test-hero', 42))!;
const initial = () => startDuel(base(), { mode: 'tutorial' });
const firstPlay: CardPlan = { plays: [{ index: 0, target: 0 }, { index: 1, target: 1 }] };
const commit = vi.fn<(p: CardPlan | 'retreat') => void>();
let root: Root;
let host: HTMLDivElement;

function mount(hero: Hero) {
  act(() => root.render(<DuelView hero={hero} act={commit} />));
}
function button(label: string) {
  const node = [...host.querySelectorAll('button')].find(b =>
    b.textContent?.trim() === label || b.getAttribute('aria-label')?.startsWith(label));
  if (!node) throw new Error('未找到按钮 ' + label);
  return node;
}
function click(...labels: string[]) {
  for (const label of labels) act(() => button(label).click());
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  commit.mockClear();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('手牌交锋', () => {
  it('手牌或目标都可以先选，预览来自真实计划，只有确认才提交', () => {
    const hero = initial();
    const table = cardTable(hero);
    mount(hero);
    expect(host.querySelectorAll('button[aria-label^="手牌 "]')).toHaveLength(4);
    expect(host.textContent).toContain(table.next.name);
    expect(button('确认出牌').disabled).toBe(true);
    click('手牌 1', '对位 1');
    expect(button('确认出牌').disabled).toBe(true);
    click('对位 2', '手牌 2');
    const preview = previewPlan(hero, firstPlay);
    const outcome = host.querySelector('[aria-label="出牌预览"]')!;
    expect(outcome.textContent).toContain('伤害 ' + preview.damage);
    expect(outcome.textContent).toContain('承伤 ' + preview.received);
    expect(button('确认出牌').disabled).toBe(false);
    expect(commit).not.toHaveBeenCalled();
    click('确认出牌');
    expect(commit).toHaveBeenCalledWith(firstPlay);
    const next = playCards(hero, firstPlay);
    mount(next);
    expect(host.textContent).toContain(next.combat!.logs[0]);
    expect(host.textContent).toContain('已出 0/2');
    expect(button('确认出牌').disabled).toBe(true);
  });

  it('查看剩余牌按公开编号排列，不能揭示抽取顺序，关闭后保留原方案', () => {
    const hero = initial();
    mount(hero);
    click('手牌 1', '对位 1', '查看牌堆');
    const list = () => [...document.querySelectorAll('[role=dialog] li')].map(li => li.textContent);
    const rows = list();
    expect(rows.map(row => Number(row?.split(' · ')[0]))).toEqual([2, 4, 6, 7, 8, 9, 11, 12]);
    const c = hero.combat!;
    mount({ ...hero, combat: { ...c, cards: { ...c.cards!, draw: [...c.cards!.draw].reverse() } } });
    expect(list()).toEqual(rows);
    act(() => document.querySelector<HTMLButtonElement>('[aria-label="关闭对话框"]')!.click());
    click('手牌 2', '对位 2', '确认出牌');
    expect(commit).toHaveBeenCalledWith(firstPlay);
  });

  it('留牌、换留、交换、直击与替换保持唯一位置，重置可丢弃整份未提交计划', () => {
    mount(initial());
    click('手牌 3', '留到下回合', '手牌 2', '改留这张', '手牌 1', '对位 1', '手牌 4', '直击本体');
    expect(button('手牌 2').textContent).toContain('已留牌');
    expect(host.textContent).toContain('已留一张牌。可选另一张改留');
    expect(button('手牌 3').textContent).not.toContain('已留牌');
    expect(button('对位 2').disabled).toBe(true);
    click('交换对位');
    expect(button('手牌 1').textContent).toContain('直击');
    click('手牌 4', '对位 2', '手牌 2', '直击本体');
    expect(button('手牌 2').textContent).not.toContain('已留牌');
    expect(button('手牌 1').textContent).not.toContain('直击');
    click('手牌 2', '撤下此牌');
    expect(button('确认出牌').disabled).toBe(true);
    click('重置选择');
    expect(host.textContent).toContain('已出 0/2');
    expect(commit).not.toHaveBeenCalled();
    click('手牌 1', '对位 1', '手牌 4', '直击本体', '手牌 2', '留到下回合', '确认出牌');
    expect(commit).toHaveBeenCalledWith({ plays: [{ index: 0, target: 0 }, { index: 3, target: 2 }], keep: 1 });
  });

  it('提前预告留牌的克制加防，续战时标明原牌及实际对位奖励', () => {
    const hero = initial();
    mount(hero);
    click('手牌 3', '留到下回合');
    expect(host.textContent).toContain('下轮用原牌对位魔法时防护 +2');
    mount(playCards(hero, { ...firstPlay, keep: 2 }));
    expect(button('手牌 1').getAttribute('aria-label')).toContain('上轮留牌');
    click('手牌 1');
    expect(host.textContent).toContain('上轮留牌，对位魔法时防护 +2');
    click('对位 1');
    expect(host.textContent).toContain('折光留牌防护 +2');
    click('手牌 1', '转为返照', '对位 1');
    expect(host.textContent).not.toContain('折光留牌防护');
  });

  it('不满足条件的招牌技可查看原因，条件满足后转化随所选手牌结算', () => {
    const hero = initial();
    mount(hero);
    click('手牌 1', '转为返照');
    expect(button('对位 1').textContent).toContain('需要对位魔法');
    expect(button('直击本体').textContent).toContain('需要对位敌牌');
    click('对位 1', '手牌 2', '对位 2');
    expect(button('确认出牌').disabled).toBe(true);
    click('手牌 1', '还原手牌', '对位 1');
    expect(button('确认出牌').disabled).toBe(false);
    const next = playCards(hero, firstPlay);
    mount(next);
    click('手牌 1', '转为返照', '对位 1', '手牌 2', '转为防御', '对位 2', '确认出牌');
    const plan: CardPlan = { plays: [{ index: 0, target: 0, as: 'signature' }, { index: 1, target: 1, as: 'guard' }] };
    expect(commit).toHaveBeenCalledWith(plan);
    expect(playCards(next, plan).combat!.triggerCount).toBe(1);
  });

  it('首领的转化针对当前招式；用道具独占回合，撤退有二次确认', () => {
    const spider = startDuel({ ...base(), level: 15 }, { mode: 'boss', id: 'C05' });
    mount(spider);
    click('手牌 2', '转为击破蛛网', '对位 1');
    expect(host.textContent).toContain('打断成功');
    click('手牌 1', '留到下回合');
    act(() => host.querySelector('summary')!.click());
    click('愈合药 × 1');
    expect(commit).not.toHaveBeenCalled();
    click('确认使用愈合药');
    expect(commit).toHaveBeenCalledWith({ plays: [], item: 'potion' });
    const next = playCards(spider, { plays: [], item: 'potion' });
    mount(next);
    expect(host.textContent).toContain('本场已使用道具');
    click('撤退', '继续战斗', '撤退');
    expect(commit).toHaveBeenCalledTimes(1);
    click('确认撤退');
    expect(commit).toHaveBeenLastCalledWith('retreat');
  });

  it('直击与交锋显示当前等级的数值，区分首领破绽与蛛网解除', () => {
    const spider = startDuel({ ...base(), level: 15 }, { mode: 'boss', id: 'C05' });
    const bonus = cardBonuses(spider);
    const broken = playCards(spider, { plays: [{ index: 0, target: 0, as: 'web' }, { index: 1, target: 1, as: 'basic' }] });
    mount(broken);
    expect(button('直击本体').textContent).toContain('攻击 +' + bonus.direct);
    expect(host.textContent).toContain('攻击 +' + bonus.attack + '、防护 +' + bonus.guard);
    expect(host.textContent).toContain('蛛网已破');
    expect(host.textContent).not.toContain('破绽增伤');
    const other = initial();
    other.combat!.broken = true;
    mount(other);
    expect(host.textContent).toContain('破绽增伤 25%');
    expect(host.textContent).not.toContain('蛛网已破');
  });

  it('方向键切换手牌与目标，Esc 撤销选中而不丢失已安排的对位', () => {
    mount(initial());
    const key = (name: string) => act(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
    });
    click('手牌 1', '对位 1');
    button('手牌 1').focus();
    key('ArrowLeft');
    expect(document.activeElement).toBe(button('手牌 4'));
    click('手牌 4');
    key('ArrowUp');
    expect(document.activeElement).toBe(button('对位 1'));
    key('ArrowLeft');
    expect(document.activeElement).toBe(button('直击本体'));
    key('Escape');
    expect(button('手牌 4').getAttribute('aria-pressed')).toBe('false');
    expect(button('手牌 1').textContent).toContain('对位 1');
    key('ArrowDown');
    expect(document.activeElement).toBe(button('手牌 1'));
    expect(commit).not.toHaveBeenCalled();
  });

  it('直击受到未拦截伤害，致命时显示警告；无效转化不展示虚假伤害', () => {
    const hero = initial();
    hero.combat!.hp = 1;
    mount(hero);
    click('手牌 1', '转为返照', '对位 1');
    const preview = host.querySelector('[aria-label="出牌预览"]')!;
    expect(preview.textContent).toContain('需要对位魔法');
    expect(preview.textContent).not.toContain('伤害');
    click('重置选择', '手牌 1', '对位 1');
    expect(preview.textContent).toContain('按当前安排暂估');
    expect(preview.textContent).toContain('按当前安排会倒下');
    expect(preview.textContent).not.toContain('本轮会倒下');
    click('手牌 4', '直击本体');
    expect(preview.textContent).not.toContain('暂估');
    expect(preview.textContent).toContain('本轮会倒下');
    expect(preview.textContent).toContain('未能打出直击');
    expect(button('对位 2').textContent).toContain('未拦截');
  });

  it('已能击败对手时无需留牌，直击改对位后按新方案重新判断', () => {
    const hero = initial();
    hero.combat!.enemyHp = 24;
    mount(hero);
    click('手牌 1', '对位 1', '手牌 4', '直击本体');
    expect(host.textContent).toContain('本轮将结束战斗，无需留牌');
    click('手牌 4', '对位 2');
    expect(host.textContent).not.toContain('无需留牌');
    expect(host.textContent).toContain('可留一张未出的手牌到下轮');
  });

  it('最后一轮不再预告或允许留牌，牌组按钮使用独立语义', () => {
    const hero = initial();
    hero.combat!.round = ROUND_LIMIT;
    mount(hero);
    expect(host.textContent).not.toContain('下轮预告');
    click('手牌 1');
    expect(button('留到下回合').disabled).toBe(true);
    const card = cardTable(hero).hand[0];
    act(() => root.render(<HandCard hero={base()} card={card} index={3} deckLabel="训练位" onClick={() => {}} />));
    expect(button('牌组 4').getAttribute('aria-haspopup')).toBe('dialog');
    expect(button('牌组 4').hasAttribute('aria-pressed')).toBe(false);
  });
});
