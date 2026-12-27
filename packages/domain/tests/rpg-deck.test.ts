import { describe, expect, it } from 'vitest';
import { PRESETS, getPreset } from '../src/rpg/catalog';
import { enlist, gain, prepare, techniques } from '../src/rpg/characters';
import {
  availableLessons, deckFor, FIRST_EDITABLE, FIRST_FLEX, learnedCards, learningOffers, LESSON_PRICE,
  prepareDeck, replacementOptions, validDeck,
} from '../src/rpg/deck';
import { deckStateSchema } from '../src/rpg/deck-state';
import { cardStats, lessonBonus } from '../src/rpg/cards';
import { previewPlan } from '../src/rpg/duel';
import { cardTable, startDuel } from '../src/rpg/table';
import { startBattle } from '../src/rpg/encounters';
import { parseWorld } from '../src/rpg/save';
import { activeHero, emptyWorld, type Hero } from '../src/rpg/state';

function slot(id = 'M03') {
  return activeHero(enlist(emptyWorld(), getPreset(id), 'test', 10))!;
}
function won(wins: number, hero = slot(), foeId = 'M01'): Hero {
  return { ...hero, records: [
    { mode: 'duel', foeId, name: getPreset(foeId).name, firstLevel: 1, wins, losses: 0, highest: 1, fastest: 5 },
    ...hero.records.filter(r => r.foeId !== foeId),
  ] };
}
function restore(hero: Hero) {
  return activeHero(parseWorld(JSON.stringify({ ...emptyWorld(), activeId: hero.id, heroes: [hero] })))!;
}
function learn(hero: Hero, id: string, price = 0) {
  return prepareDeck(hero, { kind: 'learn', id, price });
}
function replace(hero: Hero, index: number, id: string) {
  return prepareDeck(hero, { kind: 'replace', index, id });
}

describe('历练牌组与学习', () => {
  it('未编组的角色自带 12 张；25 个预设升级、更换招式与分支始终保有本流派的核心牌', () => {
    for (const preset of PRESETS) {
      const fresh = slot(preset.id);
      const initial = deckFor(fresh);
      expect(initial).toHaveLength(12);
      expect(initial.filter(c => c.slot)).toHaveLength(0);
      expect(initial.filter(c => c.kind === 'guard')).toHaveLength(2);
      expect(initial.filter(c => c.kind === 'signature' || c.kind === 'dawn')).toHaveLength(0);
      const trained = gain(replace(fresh, 0, 'strong'), 9900, 0);
      expect(trained.level).toBe(30);
      const first = deckFor(trained);
      expect(first).toHaveLength(12);
      expect(first[4]).toEqual(initial[4]);
      expect(first[FIRST_EDITABLE].kind).toBe('strong');
      expect(first.filter(c => c.skill).map(c => c.slot)).toEqual(trained.techniques);
      const swapped = prepare(prepare(trained, { kind: 'branch', index: 0, choice: 'b' }), {
        kind: 'technique', slot: trained.techniques[0],
      });
      expect(validDeck(swapped)).toBe(true);
      expect(deckFor(swapped)[4]).toEqual(initial[4]);
      expect(deckFor(swapped).filter(c => c.skill).map(c => c.slot)).toEqual(swapped.techniques);
    }
  });

  it('首胜后可自由选择一项，重战和定向购买互不吞掉进度，重复请求和旧价格不能扣款', () => {
    const hero = { ...won(1), coins: LESSON_PRICE };
    const choices = learningOffers(hero, 'M01');
    expect(choices.map(o => o.card.name)).toEqual(['丝线束缚', '杰作编织', '奇境·同命']);
    expect(choices.every(o => !o.price)).toBe(true);
    const [a, b, c] = choices.map(o => o.card.id);
    const first = learn(hero, b);
    expect(hero.deck).toBeUndefined();
    expect(learnedCards(first).map(x => x.name)).toEqual(['杰作编织']);
    expect(learningOffers(first, 'M01').map(o => o.nextFreeWin)).toEqual([3, 3]);
    expect(() => learn(first, b)).toThrow('已学过');
    expect(() => learn(first, a)).toThrow('价格');
    expect(() => learn({ ...first, coins: 0 }, a, LESSON_PRICE)).toThrow('金币不足');
    expect(() => learn(won(3, first), a, LESSON_PRICE)).toThrow('价格');
    const second = learn(first, a, LESSON_PRICE);
    expect(second.coins).toBe(0);
    expect(() => learn(second, a, LESSON_PRICE)).toThrow('已学过');
    const third = learn(won(3, second), c);
    expect(learningOffers(third, 'M01')).toEqual([]);
    expect(learnedCards(third)).toHaveLength(3);
    expect(validDeck(third)).toBe(true);
    expect(availableLessons(won(1, third, 'C01')).every(o => !o.price)).toBe(true);
  });

  it('借招奖励来自教师流派，只在对位时生效，同一人的终结起势与普通攻击有不同用途', () => {
    const h = restore(replace(learn(won(1), 'borrow-M01-1'), 3, 'borrow-M01-1'));
    const fight = startDuel(h, { mode: 'tutorial' });
    const c = fight.combat!;
    const piles = c.cards!;
    const before = { ...fight, combat: { ...c, cards: {
      ...piles, hand: [10, ...piles.hand.slice(1)], draw: piles.draw.map(x => x === 10 ? piles.hand[0] : x),
    } } };
    const after = restore({ ...before, combat: { ...before.combat, guarded: true } });
    const pair = [{ index: 0, target: 0 }, { index: 1, target: 1 }];
    const base = previewPlan(before, { plays: pair });
    const counter = previewPlan(after, { plays: pair });
    expect(counter.damage - base.damage).toBe(2);
    expect(counter.notes).toContain('丝线束缚借招增攻 2');
    const direct = { plays: [{ index: 0, target: 2 }, pair[1]] };
    expect(previewPlan(before, direct).damage).toBe(previewPlan(after, direct).damage);
    const [strike, , stance] = learningOffers(won(1, slot(), 'M05'), 'M05');
    expect(cardStats(h, strike.card)).toMatchObject({ spend: 0, counter: 'physical' });
    expect(stance.card.kind).toBe('strong');
    expect(cardStats(h, stance.card)).toMatchObject({ spend: 1, guard: 0 });
    expect(cardTable(after).hand[0]).toMatchObject({ id: 'borrow-M01-1', borrowed: 'weave' });
  });

  it('六类借招条件响应当轮已公开的信息', () => {
    const fight = startDuel(slot(), { mode: 'tutorial' });
    const c = fight.combat!;
    const active = { ...fight, combat: { ...c, hp: 50, enemyHp: 50, marks: 2, guarded: true } };
    for (const teacher of PRESETS.slice(0, 6)) {
      const { card } = learningOffers(won(1, slot(), teacher.id), teacher.id)[0];
      expect(lessonBonus(fight, card, 'physical', 100)).toBe(0);
      const target = teacher.style === 'edge' ? 'guarding' : 'magic';
      expect(lessonBonus(active, card, target, 100)).toBe(2);
      expect(cardStats(active, card).hint).toContain('对位攻击 +2');
    }
  });

  it('每个预设都能零金币学全，所有借招只保留受控的牌种，不能照搬终结技或技能参数', () => {
    let hero = slot();
    for (const foe of PRESETS) {
      hero = won(5, hero, foe.id);
      const offers = learningOffers(hero, foe.id);
      expect(offers).toHaveLength(techniques(foe).length);
      for (const { card } of offers) {
        expect(card).toMatchObject({ borrowed: foe.style, source: foe.name });
        expect(card.kind).not.toBe('finish');
        expect(card).not.toHaveProperty('skill');
        expect(card).not.toHaveProperty('slot');
        hero = learn(hero, card.id);
      }
    }
    expect(availableLessons(hero)).toHaveLength(0);
    expect(learnedCards(hero).length).toBeGreaterThan(50);
    expect(hero.coins).toBe(0);
    expect(validDeck(hero)).toBe(true);
    expect(deckStateSchema.parse(hero.deck)).toEqual(hero.deck);
  });

  it('只允许借入已学牌，每项限带一次，恢复推荐牌组不会清空收藏', () => {
    const hero = won(5);
    const [a, b] = learningOffers(hero, 'M01').map(o => o.card.id);
    const flex = FIRST_FLEX - FIRST_EDITABLE;
    expect(() => replace(hero, flex, a)).toThrow('尚未学会');
    const learned = learn(learn(hero, a), b);
    expect(() => replace(learned, 0, a)).toThrow('自由位');
    const first = replace(learned, flex, a);
    expect(() => replace(first, flex + 1, a)).toThrow('限带');
    const second = replace(first, flex + 1, b);
    expect(deckFor(second).filter(c => c.borrowed).map(c => c.id)).toEqual([a, b]);
    const reset = prepareDeck(second, { kind: 'reset' });
    expect(deckFor(reset)).toEqual(deckFor(hero));
    expect(learnedCards(reset)).toEqual(learnedCards(second));
  });

  it('基础上限、成长等级、战斗期锁定与候选提示一致', () => {
    const hero = won(1);
    const opts = replacementOptions(hero, 3);
    expect(opts.find(x => x.card.id === 'charge')?.reason).toContain('5 级');
    expect(opts.find(x => x.card.id === 'intercept')?.reason).toContain('带满');
    expect(() => replace(hero, 3, 'charge')).toThrow('5 级');
    expect(() => replace(hero, 3, 'intercept')).toThrow('带满');
    expect(() => replace(hero, 5, 'basic')).toThrow('牌位');
    expect(() => replace(hero, 1.5, 'basic')).toThrow('牌位');
    expect(deckFor(replace({ ...hero, level: 5 }, 3, 'charge'))[FIRST_FLEX].kind).toBe('charge');
    const fight = startBattle(hero, { mode: 'tutorial' });
    expect(() => replace(fight, 3, 'basic')).toThrow('战斗外');
    expect(() => learn(fight, 'borrow-M01-1')).toThrow('战斗外');
    expect(() => prepareDeck(fight, { kind: 'reset' })).toThrow('战斗外');
  });

  it('存档复原时验证学习依据、同源免费次数与牌位，拒绝篡改后的未知或重复招式', () => {
    const hero = won(1);
    const [a, b] = learningOffers(hero, 'M01').map(o => o.card.id);
    const acquired = replace(learn(hero, a), 3, a);
    expect(restore(acquired)).toEqual(acquired);
    expect(() => learn(restore(acquired), a)).toThrow('已学过');
    expect(() => restore({ ...acquired, records: [] })).toThrow();
    expect(() => restore({ ...acquired, records: [{ ...acquired.records[0], mode: 'boss' }] })).toThrow();
    const deck = acquired.deck!;
    for (const forged of [
      { ...deck, cards: [] },
      { ...deck, learned: [] },
      { ...deck, learned: [{ id: a, paid: true }] },
      { ...deck, learned: [...deck.learned, { id: b, paid: false }] },
      { ...deck, learned: [...deck.learned, { id: 'borrow-M01-8', paid: true }] },
      { ...deck, learned: [...deck.learned, ...deck.learned] },
      { ...deck, slots: [a, 'dispel', 'strong', 'basic', 'pierce'] },
      { ...deck, slots: ['intercept', 'dispel', 'strong', a, a] },
      { ...deck, slots: ['intercept', 'dispel', 'strong', 'charge', a] },
      { ...deck, slots: ['intercept', 'dispel', 'strong', 'intercept', a] },
      { ...deck, slots: ['guard'] },
    ]) expect(() => restore({ ...hero, deck: forged } as Hero)).toThrow();
  });
});
