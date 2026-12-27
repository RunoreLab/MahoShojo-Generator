import { describe, expect, it } from 'vitest';
import {
  actionsFor, activeHero, baseStats, emptyWorld, enlist, generatedCard, getPreset, intentFor, manualCard,
  parseWorld, playTurn, startBattle, techniqueInfo, updateHero, type Blueprint, type Hero,
} from '../src/rpg';
import { growthPoints } from '../src/rpg/characters';

const source = { name: '潮音', text: '冰刃斩击并留下护盾' };
const skill = {
  name: '冰刃', source: source.text, stage: 'early', effect: 'strike', condition: 'any',
  lowHp: false, spend: 0, exhaust: false,
} as const;
const legacy = { style: 'weave', growth: 'power', trait: '变化', caution: '', skills: [skill] } as const;
const make = (rider: 'ward' | 'mend' | 'none' = 'ward') => generatedCard(source, {
  ...legacy, curve: { start: -10, mid: 6, end: 10 }, skills: [{ ...skill, rider }],
});
function duel(rider: 'ward' | 'mend' | 'none', enemy = false): Hero {
  const card = make(rider);
  const slot = activeHero(enlist(emptyWorld(), enemy ? getPreset('M03') : card, 'hero', 37))!;
  const fighter = startBattle({ ...slot, level: 10, techniques: [1] }, {
    mode: 'duel', card: enemy ? card : getPreset('M03'), offset: 0,
  });
  const battle = fighter.combat!;
  return { ...fighter, combat: { ...battle, round: 3, logs: ['一', '二'], hp: battle.hp - 35, enemyHp: battle.enemyHp - 40 } };
}
const save = (hero: Hero) => {
  const world = enlist(emptyWorld(), hero.card, hero.id, hero.seed);
  return activeHero(parseWorld(JSON.stringify(updateHero(world, hero))))!;
};

describe('AI 设计的阶段配点与技能组合', () => {
  it('各阶段实际改变攻守，所有极端曲线逐级不倒退，同级预算取整误差有界', () => {
    const card = make();
    expect([1, 8, 15, 30].map((level) => growthPoints(card.curve!, level))).toEqual([-10, -2, 6, 10]);
    expect(baseStats(card, 1)).toEqual({ hp: 111, attack: 13 });
    for (const start of [-10, 10]) for (const mid of [-10, 10]) for (const end of [-10, 10]) {
      const custom = { ...card, curve: { start, mid, end } };
      let last = { hp: 0, attack: 0 };
      for (let level = 1; level <= 30; level++) {
        const stats = baseStats(custom, level);
        expect(stats.hp).toBeGreaterThan(last.hp);
        expect(stats.attack).toBeGreaterThanOrEqual(last.attack);
        expect(Math.abs(stats.hp * stats.attack / (1400 * 1.05 ** (2 * (level - 1))) - 1)).toBeLessThan(0.045);
        last = stats;
      }
    }
  });

  it('保留旧属性与旧档，拒绝越界、冒用手工模板、非法技能，不改写旧战斗', () => {
    const card = generatedCard(source, legacy);
    const manual = manualCard(source, 'weave', 'power');
    for (const level of [1, 8, 15, 30]) expect(baseStats(card, level)).toEqual(baseStats(manual, level));
    const hero = startBattle(activeHero(enlist(emptyWorld(), card, 'hero', 1))!, { mode: 'tutorial' });
    expect(save(hero)).toEqual(hero);
    for (const invalid of [
      { ...make(), origin: 'manual', id: manual.id },
      { ...make(), curve: { start: -11, mid: 0, end: 1 } },
      { ...make(), skills: [{ ...skill, rider: 'permanent' }] },
    ]) expect(() => save({ ...hero, card: invalid as Blueprint })).toThrow(/存档/);
  });

  it('取舍反映在战斗预览、伤害、治疗和护身，同时扣减反射上限', () => {
    const preview = (h: Hero) => actionsFor(h).find((a) => a.id === 'skill-1')!;
    const plain = preview(duel('none'));
    const ward = preview(duel('ward'));
    const mend = preview(duel('mend'));
    expect(ward.damage).toBeLessThan(plain.damage);
    expect(ward.received).toBeLessThan(plain.received);
    expect(mend.healed).toBeGreaterThan(plain.healed);
    expect(mend.damage).toBe(ward.damage);
    expect(techniqueInfo({ ...skill, effect: 'reflect', rider: 'ward' }).reflect).toBeCloseTo(1.28);
    const hero = duel('mend');
    const next = playTurn(hero, mend.id);
    expect(next.combat!.hp).toBe(hero.combat!.hp + mend.healed - mend.received);
    expect(playTurn(save(hero), mend.id)).toEqual(next);
  });

  it('作为对手时也支付直击代价，意图、预览和结算与存档重开一致', () => {
    const [normal, ward, mend] = [duel('none', true), duel('ward', true), duel('mend', true)];
    const basic = (hero: Hero) => actionsFor(hero).find((a) => a.id === 'basic')!;
    expect(intentFor(ward).hint).toContain('护身');
    expect(basic(ward).damage).toBeLessThan(basic(normal).damage);
    expect(basic(ward).received).toBeLessThan(basic(normal).received);
    expect(basic(mend).restored).toBeGreaterThan(0);
    for (const enemy of [ward, mend]) {
      const action = basic(enemy);
      const next = playTurn(save(enemy), action.id);
      expect(next.combat!.enemyHp).toBe(enemy.combat!.enemyHp - action.damage + action.restored);
    }
  });
});
