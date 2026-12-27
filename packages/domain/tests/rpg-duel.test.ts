import { describe, expect, it } from 'vitest';
import {
  actionsFor, activeHero, BOSSES, cardStats, cardTable, deckFor, emptyWorld, enemyStats, enlist, generatedCard, getPreset,
  heroStats, parseWorld, playCards, playTurn, PRESETS, previewPlan, startDuel, techniques, type CardPlan,
  type CardPlay, type Combat, type Hero,
} from '../src/rpg';
import { deal } from '../src/rpg/table';

function slot(id = 'M03', level = 1, seed = 42) {
  const h = activeHero(enlist(emptyWorld(), getPreset(id), 'test', seed))!;
  h.level = level;
  h.techniques = techniques(h.card).filter(s => s.level <= level).slice(-2).map(s => s.slot);
  return h;
}

const load = (hero: Hero) => parseWorld(JSON.stringify({ ...emptyWorld(), heroes: [hero], activeId: 'test' })).heroes[0];
const patch = (h: Hero, overrides: Partial<Combat>) => ({ ...h, combat: { ...h.combat!, ...overrides } });
const tutorial = (id = 'M03') => startDuel(slot(id), { mode: 'tutorial' });
const pair = (first?: CardPlay['as'], second?: CardPlay['as']): CardPlan => ({
  plays: [{ index: 0, target: 0, as: first }, { index: 1, target: 1, as: second }],
});

describe('手牌战斗与快照', () => {
  it('25 个预设的抽牌、意图、状态和日志可以逐轮重放，留牌占据手牌而不参与重洗', () => {
    for (const p of PRESETS) {
      let h = startDuel(slot(p.id, 22), { mode: 'duel', card: getPreset('C02'), offset: 0 });
      while (h.combat) {
        const c = h.combat;
        const before = JSON.stringify(h);
        const table = cardTable(h);
        const plan: CardPlan = { ...pair('guard', 'basic'), keep: 3 };
        const preview = previewPlan(h, plan);
        expect(preview.reason).toBeUndefined();
        const next = playCards(h, plan);
        expect(playCards(load(h), plan)).toEqual(next);
        expect(JSON.stringify(h)).toEqual(before);
        if (next.combat) {
          expect(next.combat.cards!.hand[0]).toBe(c.cards!.hand[3]);
          expect(next.combat.hp).toBe(c.hp + preview.healed - preview.received);
          expect(next.combat.enemyHp).toBe(c.enemyHp - preview.damage + preview.restored);
          expect(cardTable(next).enemies).toContainEqual(table.next);
        }
        h = load(next);
      }
      expect(h.records[0].wins + h.records[0].losses).toBe(1);
    }
  });

  it('每个预设在初战按提示对位，至迟第二轮可触发本流派招牌技', () => {
    for (const preset of PRESETS) {
      const hero = tutorial(preset.id);
      const p = pair();
      if (preset.style === 'echo') p.plays[1].index = 2;
      const next = load(playCards(hero, p));
      expect(cardTable(next).enemies).toContainEqual(cardTable(hero).next);
      const skill = pair('signature');
      expect(previewPlan(next, skill).reason, preset.name).toBeUndefined();
      expect(playCards(next, skill).combat?.triggerCount, preset.name).toBe(1);
    }
  });

  it('洗牌始终守恒，分开的随机流保证留牌不会重掷敌方行动', () => {
    let cards = tutorial().combat!.cards!;
    for (let i = 0; i < 100; i++) {
      const held = cards.hand[i % 4];
      cards = deal(cards, i % 4);
      expect(cards.hand[0]).toBe(held);
      expect([...cards.hand, ...cards.discard, ...cards.draw].sort((a, b) => a - b)).toEqual(Array.from({ length: 12 }, (_, j) => j));
    }
    const hero = tutorial();
    const play = pair();
    const a = playCards(hero, play);
    const b = playCards(hero, { ...play, keep: 2 });
    expect(cardTable(a).enemies).toEqual(cardTable(b).enemies);
    expect(a.combat!.cards!.hand).not.toEqual(b.combat!.cards!.hand);
  });

  it('上轮留牌按原招克制敌人时额外加防，直击、转化或不克制时没有加成', () => {
    const hero = load(playCards(tutorial(), { ...pair(), keep: 2 }));
    const cards = hero.combat!.cards!;
    const plain = load(patch(hero, { cards: { ...cards, held: undefined } }));
    expect(cardTable(hero).hand.filter(card => card.held).map(card => card.name)).toEqual(['折光']);
    expect(cardTable(hero).enemies[0].kind).toBe('magic');
    const plan = pair(undefined, 'guard');
    const prepared = previewPlan(hero, plan);
    expect(prepared.reason).toBeUndefined();
    expect(prepared.notes).toContain('折光留牌防护 +2');
    expect(prepared.received).toBe(previewPlan(plain, plan).received - 2);
    const after = load(playCards(hero, plan));
    expect(after.combat!.hp).toBe(hero.combat!.hp - prepared.received);
    expect(cardTable(after).hand.some(card => card.held)).toBe(false);
    for (const other of [pair('signature'), { plays: [{ index: 0, target: 2 }, { index: 1, target: 1 }] }]) {
      expect(previewPlan(hero, other)).toEqual(previewPlan(plain, other));
    }
    const third = load(playCards(hero, { plays: [{ index: 1, target: 0 }, { index: 2, target: 1 }], keep: 0 }));
    expect(cardTable(third).enemies[1].kind).toBe('guarding');
    const offType = { plays: [{ index: 0, target: 1 }, { index: 1, target: 0 }] };
    expect(previewPlan(third, offType).notes.join('')).not.toContain('留牌防护');
  });

  it('保存时拒绝错位、缺失、重复的实体牌与损坏的随机状态', () => {
    const h = tutorial();
    const cards = h.combat!.cards!;
    for (const bad of [
      { hand: [0, 0, 1, 2] }, { hand: [0, 2, 4, 12] }, { seed: -1 }, { draw: cards.draw.slice(1) },
      { held: true as const }, { discard: [0] }, { hand: [1, 2] }, { hand: [cards.draw[0], ...cards.hand.slice(1)] },
    ]) expect(() => load(patch(h, { cards: { ...cards, ...bad } }))).toThrow();
    expect(actionsFor(h)).toEqual([]);
    expect(() => playTurn(h, 'basic')).toThrow('手牌');
  });

  it('旧版输入不能绕过行动次数、位置、费用、转换、道具或留牌校验', () => {
    const h = tutorial();
    const a = { index: 0, target: 0 };
    const b = { index: 1, target: 1 };
    const invalid: CardPlan[] = [
      { plays: [] }, { plays: [a] }, { plays: [a, b, { index: 3, target: 2 }] },
      { plays: [a, { ...b, target: 0 }] }, { plays: [a, { ...b, index: 0 }] },
      { plays: [a, { ...b, index: 4 }] }, { plays: [a, { ...b, target: -1 }] },
      { plays: [a, { ...b, index: 1.5 }] }, { plays: [a, b], keep: 0 }, { plays: [a, b], keep: 4 },
      { plays: [a], item: 'potion' }, { plays: [], item: 'potion', keep: 2 }, { plays: [], item: 'bomb' },
      pair('signature'), pair('web'), pair('dawn'), pair('strong'),
    ];
    for (const plan of invalid) {
      expect(previewPlan(h, plan).reason).toBeTruthy();
      expect(() => playCards(h, plan)).toThrow();
    }
    const second = playCards(h, pair());
    expect(previewPlan(second, pair('signature', 'signature')).reason).toContain('一次');
    expect(previewPlan(patch(second, { energy: 0 }), pair('signature')).reason).toContain('能量');
    const third = playCards(second, pair('signature'));
    expect(third.combat?.triggerCount).toBe(1);
    expect(previewPlan(third, pair('signature')).reason).toContain('冷却');
    const used = playCards(h, { plays: [], item: 'potion' });
    expect(used.bag.potion).toBe(0);
    expect(used.combat!.round).toBe(2);
    expect(() => playCards({ ...used, bag: h.bag }, { plays: [], item: 'potion' })).toThrow();
    const fled = playCards(used, 'retreat');
    expect(fled.result).toMatchObject({ outcome: 'retreat', xp: 0, coins: 0 });
    expect(fled.bag.potion).toBe(0);
    expect(() => playCards(fled, pair())).toThrow();
  });

  it('道具独占一轮，两路分别减伤，星砂可为下轮消除冷却', () => {
    const h = patch(tutorial(), { hp: 55, cooldowns: [2, 0, 0, 0, 0, 0] });
    const incoming = cardTable(h).enemies.map(e => Math.round(e.damage / 2));
    const potion = previewPlan(h, { plays: [], item: 'potion' });
    expect(potion.lanes.slice(0, 2).map(l => l.received)).toEqual(incoming);
    expect(potion.healed).toBe(20);
    expect(playCards(h, { plays: [], item: 'potion' }).combat).toMatchObject({
      hp: 55 + potion.healed - potion.received, cooldowns: [1, 0, 0, 0, 0, 0],
    });
    const refill = playCards({ ...h, bag: { ...h.bag, tonic: 1 } }, { plays: [], item: 'tonic' });
    expect(refill.combat).toMatchObject({
      hp: 55 - potion.received, cooldowns: [0, 0, 0, 0, 0, 0], energy: 3, marks: 3, usedItem: true,
    });
    expect(previewPlan(refill, pair('signature')).reason).toBeUndefined();
  });

  it('成功追加收益，交锋失败仍有基础伤害，直击不能抢在致命反击前', () => {
    const h = tutorial();
    const first = previewPlan(h, pair());
    expect(first.lanes[0].success).toBe(true);
    const weak = previewPlan(h, pair('basic', 'guard'));
    expect(weak.lanes[0].success).toBe(false);
    expect(weak.lanes[0].damage).toBeGreaterThan(0);
    const plan = { plays: [{ index: 0, target: 0 }, { index: 3, target: 2 }] };
    const low = patch(h, { hp: 1, enemyHp: first.lanes[0].damage + 1 });
    expect(previewPlan(low, plan).lanes[2].damage).toBe(0);
    expect(playCards(low, plan).result?.outcome).toBe('loss');
    expect(playCards(patch(low, { enemyHp: 1 }), plan).result?.outcome).toBe('win');
    const rescued = patch(startDuel(slot('M03', 25), { mode: 'boss', id: 'M13' }), { hp: 1 });
    const survivor = playCards(rescued, { plays: [{ index: 0, target: 0, as: 'basic' }, { index: 1, target: 2, as: 'basic' }] });
    expect(survivor.combat).toMatchObject({ hp: 1, savedOnce: true });
  });

  it('败局只提示同一手牌可行的改法，不泄露未来或把超时当作可救回的局面', () => {
    const h = patch(tutorial(), { hp: 5 });
    const rush = { plays: [{ index: 0, target: 0 }, { index: 3, target: 2 }] };
    const cover = { plays: [rush.plays[0], { index: 3, target: 1, as: 'guard' as const }] };
    const saved = playCards(h, cover);
    expect(saved.combat?.hp).toBe(4);
    const loss = playCards(h, rush);
    expect(loss.result?.outcome).toBe('loss');
    expect(loss.result?.summary).toContain('转为防御，改接「佯攻」，本轮可保留 4 生命');
    expect(load(loss)).toEqual(loss);
    expect(playCards(patch(h, { round: 18 }), rush).result?.summary).not.toContain('可保留');
    expect(playCards(patch(h, { enemyHp: 12 }), rush).result?.summary).toContain('本轮就能击败对手');
  });

  it.each([
    ['C02', 2, 'guard'], ['C03', 2, 'strong'], ['C05', 1, 'web'], ['C06', 2, 'strong'],
    ['C07', 3, 'basic'], ['M13', 2, 'guard'], ['M13', 3, 'strong'],
  ] as const)('%s 第 %i 轮的预告稳定，反制仅压制对应敌招', (id, round, as) => {
    const level = BOSSES.find(b => b.id === id)!.level;
    let h = startDuel(slot('M03', level), { mode: 'boss', id });
    for (let i = 1; i < round; i++) {
      const next = cardTable(h).next;
      h = playCards(h, pair('guard', 'guard'));
      expect(cardTable(h).enemies).toContainEqual(next);
    }
    const c = patch(h, { energy: 2 });
    const plan = pair(as, 'basic');
    const p = previewPlan(c, plan);
    expect(p.reason).toBeUndefined();
    expect(p.lanes[0].received).toBe(0);
    expect(p.lanes[1].received).toBeGreaterThan(0);
    const actual = playCards(c, plan);
    if (id === 'C05') expect(actual.combat!.broken).toBe(true);
    if (id === 'C03') expect(playCards(c, pair('basic', 'basic')).combat!.exhausted).toBe(true);
  });

  it('招式附带回生与自身汲取分别计算，护身降低本路承伤，代价和封锁不能绕过', () => {
    const hero = slot('M03', 22);
    const skill = { ...hero.card.skills[0], effect: 'drain' as const, rider: 'mend' as const,
      condition: 'any' as const, spend: 1, exhaust: true };
    const stage = startDuel({ ...hero, card: { ...hero.card, skills: [skill] }, techniques: [1] },
      { mode: 'duel', card: getPreset('C03'), offset: 0 });
    const c = stage.combat!;
    const cards = c.cards!;
    const hand = [5, 0, 1, 2];
    const draw = [...cards.hand, ...cards.draw].filter(n => !hand.includes(n));
    const h = patch(stage, { hp: 100, cards: { ...cards, hand, draw }, marks: 1 });
    expect(deckFor(h)[5].kind).toBe('drain');
    expect(previewPlan(h, pair()).healed).toBe(2 * Math.round(heroStats(h).hp * 0.04));
    const r = playCards(h, pair());
    expect(r.combat).toMatchObject({ exhausted: true, marks: 1, energy: c.energy });
    expect(previewPlan(patch(h, { marks: 0 }), pair()).reason).toContain('印记');
    const ward = { ...h, card: { ...h.card, skills: [{ ...skill, rider: 'ward' as const }] } };
    expect(previewPlan(ward, pair()).lanes[0].received).toBe(Math.round(previewPlan(h, pair()).lanes[0].received * 0.82));
    expect(cardStats(ward, cardTable(ward).hand[0]).hint).toContain('18%');
  });

  it('提炼出的近攻反射按自己的条件生效，附加护身也要支付反射威力', () => {
    const make = (rider: 'none' | 'ward') => {
      const skill = { ...getPreset('M03').skills[0], source: '弹开近攻', condition: 'physical' as const, rider };
      const card = generatedCard({ name: '回身', text: '弹开近攻' }, {
        style: 'mirror', growth: 'balanced', trait: '反弹近攻', caution: '', skills: [skill],
      });
      const start = startDuel({ ...slot('M03', 3), card, techniques: [1] }, { mode: 'tutorial' });
      const cards = start.combat!.cards!;
      return load(patch(start, { cards: { ...cards, hand: [5, 2, 4, 9], draw: cards.draw.map(n => n === 5 ? 0 : n) } }));
    };
    const flat = make('none');
    const ward = make('ward');
    for (const h of [flat, ward]) {
      const stats = cardStats(h, cardTable(h).hand[0]);
      expect(stats.counter).toBe('physical');
      const p = previewPlan(h, pair());
      expect(p.reason).toBeUndefined();
      expect(p.lanes[0].damage).toBe(stats.attack + 3 + (h === flat ? 3 : 2));
      const next = playCards(h, pair());
      expect(next.combat?.enemyHp).toBe(h.combat!.enemyHp - p.damage);
    }
  });

  it('灼烧每回合只结算一次，重复施加不叠加，清空生命后不会越界', () => {
    const hero = tutorial('M06');
    const plan = { plays: [{ index: 2, target: 0 }, { index: 1, target: 1, as: 'signature' as const }] };
    const forecast = previewPlan(hero, plan);
    expect(forecast.notes.filter(n => n.includes('灼烧'))).toHaveLength(1);
    expect(playCards(hero, plan).combat!.burn).toBe(2);
    const last = patch(hero, { enemyHp: 1 });
    expect(previewPlan(last, plan).damage).toBe(1);
    expect(previewPlan(last, plan).notes.join()).not.toContain('灼烧');
  });

  it('敌方生命与预览一致，重复提交结算失败，试炼需要在击杀前施展足够次数', () => {
    const h = startDuel(slot('M06', 30), { mode: 'trial', level: 30 });
    expect(h.combat!.enemyHp).toBe(enemyStats(h.combat!).hp);
    const last = patch(h, { enemyHp: 1, triggerCount: 1, round: 6 });
    const lost = playCards(last, pair('basic'));
    expect(lost.result?.outcome).toBe('loss');
    const won = playCards(last, pair('signature'));
    expect(won.result?.outcome).toBe('win');
    expect(() => playCards(won, pair())).toThrow();
    expect(startDuel(won, { mode: 'master', id: 'C02' }).combat!.level).toBe(30);
  });
});
