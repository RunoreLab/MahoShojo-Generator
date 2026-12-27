import type { RpgTechnique } from '@mahoshojo/contracts/rpg';
import { BRANCHES, GEAR, ITEMS } from './catalog';
import { MAX_CARDS, MAX_HEROES, xpNeeded, type Blueprint, type Gear, type Hero, type Item, type World } from './state';

export const MAX_LEVEL = 30;
export const TRIALS = [10, 20, 30] as const;
export const TRIAL_REWARDS = ['解锁绝境技「破晓」', '开场获得 1 枚印记', '开放首领极限挑战'] as const;
export const hasTrial = (hero: Hero, level: number) => hero.records.some((r) =>
  r.mode === 'trial' && r.foeId === 'trial-' + level && r.wins > 0);

const training: RpgTechnique[] = [
  { name: '迎击', effect: 'weaken', source: '基础训练', stage: 'early', condition: 'any', spend: 0, lowHp: false, exhaust: false },
  { name: '裂空', effect: 'pierce', source: '基础训练', stage: 'middle', condition: 'any', spend: 1, lowHp: false, exhaust: false },
  { name: '孤注一掷', effect: 'finish', source: '基础训练', stage: 'late', condition: 'any', spend: 2, lowHp: false, exhaust: true },
];

export function techniques(card: Blueprint) {
  const skills = card.skills.length ? card.skills : training;
  return skills.map((skill, index) => ({
    ...skill, slot: index + 1,
    level: skill.effect === 'finish' ? 20 : { early: 3, middle: 8, late: 20 }[skill.stage],
  }));
}

export function nextMilestone(hero: Hero) {
  const path = [
    ...BRANCHES.map((b) => ({ level: b.level, name: b.name + '强化' })),
    ...techniques(hero.card),
    ...TRIALS.map((level) => ({ level, name: '专属试炼' })),
  ];
  return path.filter((v) => v.level > hero.level).sort((a, b) => a.level - b.level)[0];
}

// A point moves 1% toward attack. The reciprocal HP factor keeps the pre-rounding budget constant.
export function growthPoints(curve: NonNullable<Blueprint['curve']>, level: number) {
  return level <= 15
    ? curve.start + (curve.mid - curve.start) * (level - 1) / 14
    : curve.mid + (curve.end - curve.mid) * (level - 15) / 15;
}

export function baseStats(card: Blueprint, level: number, gear: Gear = 'none') {
  const scale = 1.05 ** (level - 1);
  const factor = card.curve ? 1 + growthPoints(card.curve, level) / 100 : null;
  const hp = factor ? 100 / factor : { balanced: 100, power: 90, vitality: 112 }[card.growth];
  const atk = factor ? 14 * factor : { balanced: 14, power: 15.4, vitality: 12.6 }[card.growth];
  return {
    hp: Math.round(hp * scale * (gear === 'charm' ? 1.12 : gear === 'needle' ? 0.91 : 1)),
    attack: Math.round(atk * scale * (gear === 'needle' ? 1.1 : gear === 'charm' ? 0.94 : 1)),
  };
}
// Match earlier trials to their original stats so high level characters can still trigger low-HP moves.
export const heroStats = (hero: Hero) => baseStats(
  hero.card, hero.combat?.mode === 'trial' ? hero.combat.level : hero.level, hero.gear,
);

export function remember(world: World, card: Blueprint): World {
  if (card.origin === 'preset' || world.library.some((entry) => entry.id === card.id)) return world;
  if (world.library.length >= MAX_CARDS) throw new Error('方案已满，请先整理自定义方案。');
  return { ...world, library: [card, ...world.library] };
}

export function enlist(world: World, card: Blueprint, id: string, seed: number): World {
  if (world.heroes.length >= MAX_HEROES) throw new Error('本机最多保存 12 名角色。请先备份并整理已有角色。');
  if (world.heroes.some((h) => h.id === id)) throw new Error('角色编号重复。');
  const hero: Hero = {
    card, id, seed, level: 1, xp: 0, coins: 0, branches: ['a', 'a', 'a'], techniques: [],
    gear: 'none', owned: [], bag: { potion: 1, tonic: 0, bomb: 0 }, records: [], combat: null, result: null,
  };
  return { ...remember(world, card), activeId: id, heroes: [...world.heroes, hero] };
}

export function updateHero(world: World, hero: Hero): World {
  if (hero.id !== world.activeId) throw new Error('当前角色已切换，请重新选择。');
  return { ...world, heroes: world.heroes.map((h) => h.id === hero.id ? hero : h) };
}

export function gain(hero: Hero, xp: number, coins: number): Hero {
  const next = { ...hero, xp: hero.xp + xp, coins: Math.min(1_000_000_000, hero.coins + coins), techniques: [...hero.techniques] };
  while (next.level < MAX_LEVEL && next.xp >= xpNeeded(next.level)) {
    next.xp -= xpNeeded(next.level);
    next.level++;
    for (const skill of techniques(hero.card)) {
      if (skill.level === next.level && next.techniques.length < 2) next.techniques.push(skill.slot);
    }
  }
  if (next.level === MAX_LEVEL) next.xp = 0;
  return next;
}

export type Preparation =
  | { kind: 'branch'; index: number; choice: 'a' | 'b' }
  | { kind: 'technique'; slot: number }
  | { kind: 'item'; item: Item }
  | { kind: 'gear'; gear: Gear };

export function prepare(hero: Hero, action: Preparation): Hero {
  if (hero.combat) throw new Error('请在战斗外调整配置。');
  if (action.kind === 'branch') {
    if (!BRANCHES[action.index] || hero.level < BRANCHES[action.index].level) throw new Error('尚未开放该强化。');
    const branches: Hero['branches'] = [...hero.branches];
    branches[action.index] = action.choice;
    return { ...hero, branches };
  }
  if (action.kind === 'technique') {
    const skill = techniques(hero.card).find((s) => s.slot === action.slot);
    if (!skill || hero.level < skill.level) throw new Error('尚未习得此招式。');
    const equipped = hero.techniques;
    if (equipped.includes(action.slot)) return { ...hero, techniques: equipped.filter((s) => s !== action.slot) };
    if (equipped.length === 2) throw new Error('只能携带两个招式，请先卸下一个。');
    return { ...hero, techniques: [...equipped, action.slot] };
  }
  if (action.kind === 'item') {
    const { item } = action;
    if (hero.bag[item] >= 9) throw new Error('每种道具最多携带 9 件。');
    if (ITEMS[item].price > hero.coins) throw new Error('金币不足。');
    return { ...hero, coins: hero.coins - ITEMS[item].price, bag: { ...hero.bag, [item]: hero.bag[item] + 1 } };
  }
  const { gear } = action;
  if (gear === 'none' || hero.owned.includes(gear)) return { ...hero, gear };
  if (GEAR[gear].price > hero.coins) throw new Error('金币不足。');
  return { ...hero, gear, owned: [...hero.owned, gear], coins: hero.coins - GEAR[gear].price };
}
