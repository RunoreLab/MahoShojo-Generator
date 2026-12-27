import type { RpgTechnique } from '@mahoshojo/contracts/rpg';
import { riderInfo } from './riders';
import { BOSSES, getPreset } from './catalog';
import { baseStats, hasTrial, techniques, TRIALS } from './characters';
import type { Blueprint, Category, Combat, Hero, IntentKind } from './state';

export const MODES = { tutorial: '初战练习', duel: '自由挑战', boss: '首领', trial: '专属试炼', master: '极限挑战' };
export const ROUND_LIMIT = 18;
export const trialGoal = (level: number) => level === 10 ? 1 : 2;
export const clamp = (n: number, max: number) => Math.min(max, Math.max(0, n));
export const nextSeed = (seed: number) => (Math.imul(seed, 1664525) + 1013904223) >>> 0;

export type Encounter =
  | { mode: 'tutorial' }
  | { mode: 'duel'; card: Blueprint; offset: number }
  | { mode: 'trial'; level: number }
  | { mode: 'boss' | 'master'; id: string };

export function opponent(hero: Hero, target: Encounter): { foe: Blueprint; level: number; mode: Category } {
  const { mode } = target;
  if (target.mode === 'tutorial') return { mode, foe: getPreset('C01'), level: 1 };
  if (target.mode === 'duel') {
    if (!Number.isInteger(target.offset) || Math.abs(target.offset) > 2) throw new Error('自由挑战等级差不能超过 2。');
    return { mode, foe: target.card, level: Math.max(1, Math.min(30, hero.level + target.offset)) };
  }
  if (target.mode === 'trial') {
    if (!TRIALS.some((l) => l === target.level) || hero.level < target.level) throw new Error('尚未开放该试炼。');
    const foe = { ...hero.card, id: 'trial-' + target.level, name: '镜中倒影 · ' + target.level };
    return { mode, foe, level: target.level };
  }
  const boss = BOSSES.find((b) => b.id === target.id);
  if (!boss) throw new Error('首领不存在。');
  if (target.mode === 'master' && !hasTrial(hero, 30)) throw new Error('请先完成 30 级试炼。');
  return { mode, foe: getPreset(boss.id), level: target.mode === 'master' ? 30 : boss.level };
}

type Match = Pick<Combat, 'mode' | 'level' | 'foe'>;
export function duelEnemyStats(fight: Match) {
  const stats = baseStats(fight.foe, fight.level);
  const [hp, attack] = {
    tutorial: [1.02, 0.72], duel: [1.6 + 0.0044 * fight.level, 1.14 + 0.0025 * fight.level], trial: [1.78, 1.04],
    boss: [1.71, 1.2], master: [1.97, 1.26],
  }[fight.mode];
  const tuning: Record<string, number> = { C02: 1.11, C03: 1.17, C05: 1.16, C06: 1.04, C07: 1.21, M13: 1.32 };
  const factor = fight.mode === 'boss' || fight.mode === 'master' ? (tuning[fight.foe.id] ?? 1) : 1;
  return { hp: Math.round(stats.hp * hp * factor * (fight.mode === 'master' ? 1.05 : 1)), attack: Math.round(stats.attack * attack) };
}

// Legacy fights must retain their original stat budget, even when restored from a new document.
export function enemyStats(fight: Match & Pick<Combat, 'cards'>) {
  if (fight.cards) return duelEnemyStats(fight);
  const stats = baseStats(fight.foe, fight.level);
  const [hp, attack] = {
    tutorial: [0.88, 0.72], duel: [1.18 + 0.0044 * fight.level, 1.16 + 0.0025 * fight.level], trial: [1.47, 1.02],
    boss: [1.64, 1.19], master: [1.91, 1.25],
  }[fight.mode];
  const boss = fight.mode === 'boss' || fight.mode === 'master';
  const tuning: Record<string, number> = { C02: 1.17, C03: 1.03, C05: 0.98, C06: 0.94, C07: 1.28, M13: 1.29 };
  const guard = boss ? (tuning[fight.foe.id] ?? 1) * (fight.mode === 'master' ? 1.05 : 1) : 1;
  return { hp: Math.round(stats.hp * hp * guard), attack: Math.round(stats.attack * attack) };
}

export function startBattle(hero: Hero, target: Encounter): Hero {
  if (hero.combat) throw new Error('请先完成当前战斗。');
  const match = opponent(hero, target);
  const lamp = Number(hero.gear === 'lamp');
  const seed = nextSeed(hero.seed);
  const hp = baseStats(hero.card, match.mode === 'trial' ? match.level : hero.level, hero.gear).hp;
  return {
    ...hero, seed, result: null,
    combat: {
      ...match, round: 1, seed: nextSeed(seed), hp, enemyHp: enemyStats(match).hp,
      energy: 1 + lamp + Number(hero.level >= 15 && hero.branches[1] === 'a'),
      marks: lamp + Number(hasTrial(hero, 20)), guarded: false, exhausted: false,
      cooldowns: [0, 0, 0, 0, 0, 0], barrier: hero.level >= 15 && hero.branches[1] === 'b' ? Math.round(hp * 0.16) : 0,
      burn: 0, usedItem: false, savedOnce: false, broken: false, lastAttack: null,
      previousEnemy: null, heavy: false, triggerCount: 0, enemyMarks: 0, enemyExhausted: false, logs: [],
    },
  };
}

export const CONDITIONS = { any: '', magic: '对手施法', physical: '对手近攻', guarding: '对手防守', afterGuard: '上回合防御' };
export function meetsCondition(skill: RpgTechnique, attack: IntentKind | null, guarded: boolean) {
  if (skill.effect === 'reflect' && (!attack || attack === 'guarding')) return false;
  return skill.condition === 'any' || skill.condition === attack || (skill.condition === 'afterGuard' && guarded);
}

type Special = 'pincer' | 'song' | 'web' | 'theft' | 'erase' | 'star' | 'chart';
export type Intent = {
  kind: IntentKind; name: string; hint: string; damage: number; heavy: boolean;
  special?: Special; skill?: RpgTechnique; healing: number; resist?: number;
};
export const ATTACKS = { physical: '近攻', magic: '魔法', guarding: '防守' };

const patterns: Record<Special, [IntentKind, string, number, string]> = {
  pincer: ['physical', '双首夹击', 2.28, '普通防御能让它扑空，下回合受伤增加 25%。'],
  song: ['magic', '蛹中合唱', 1.38, '下回合封锁技能。强攻或穿透可以打断。'],
  web: ['guarding', '倒悬蛛网', 0.72, '用「击破蛛网」拆除头顶的真网，否则攻击受到压制。'],
  theft: ['magic', '长影掠夺', 1.12, '花光能量可打断。每剩 1 能量，追加伤害并治疗自身。'],
  erase: ['guarding', '归元', 1.36, '魔法招式受到压制。普通攻击可以击穿并打断。'],
  star: ['magic', '坠星', 2.58, '普通防御可消除冲击，令下回合进攻增伤 25%。'],
  chart: ['magic', '星图重构', 1.58, '强攻或穿透可阻止其恢复生命。'],
};

function specialAttack(fight: Combat): Special | undefined {
  if (fight.mode !== 'boss' && fight.mode !== 'master') return;
  const r = fight.round;
  switch (fight.foe.id) {
    case 'C02': return r % 3 === 2 ? 'pincer' : undefined;
    case 'C03': return r % 3 === 2 ? 'song' : undefined;
    case 'C05': return !fight.broken && r % 3 === 1 ? 'web' : undefined;
    case 'C06': return r % 3 === 2 ? 'theft' : undefined;
    case 'C07': return r % 3 === 0 ? 'erase' : undefined;
    case 'M13': return r % 4 === 2 ? 'star' : r % 4 === 3 ? 'chart' : undefined;
  }
}

const enemySkillInfo: Record<RpgTechnique['effect'], [IntentKind, number, string]> = {
  strike: ['physical', 1.55, '正面冲击。'],
  guard: ['guarding', 0.84, '护盾减伤 60%，可被穿透。'],
  reflect: ['magic', 1.36, '借上一次来袭的力量反击。'],
  heal: ['magic', 0.65, '回复自身生命。'],
  charge: ['physical', 1.02, '补满印记，准备下一次爆发。'],
  pierce: ['physical', 1.22, '防御与技能减伤效果减半。'],
  burn: ['magic', 1.45, '灼热的魔力集中爆发。'],
  weaken: ['magic', 0.97, '下回合封锁技能。'],
  drain: ['magic', 1.1, '抽取 1 点能量。'],
  finish: ['magic', 2.24, '全力一击。'],
};

/** Visible before input. Only saved state (including the previous move) influences the decision. */
export function intentFor(hero: Hero): Intent {
  const fight = hero.combat;
  if (!fight) throw new Error('尚未进入战斗。');
  const { attack, hp } = enemyStats(fight);
  const special = specialAttack(fight);
  if (special) {
    const [kind, name, multiplier, hint] = patterns[special];
    return { special, kind, name, hint, damage: Math.round(attack * multiplier), heavy: multiplier >= 1.8,
      healing: special === 'chart' ? Math.round(hp * 0.12) : 0 };
  }
  const practice = fight.mode === 'tutorial' || fight.mode === 'trial';
  const window = practice && fight.round % 3 === 2;
  const roll = fight.seed / 0x1_0000_0000;
  if (!practice && (fight.round % 3 === 0 || fight.round > 2 && roll < 0.16) && !fight.enemyExhausted) {
    const choices = techniques(fight.foe).filter((s) =>
      s.level <= fight.level && s.spend <= fight.enemyMarks && (!s.lowHp || fight.enemyHp * 2 < hp)
      && meetsCondition(s, fight.lastAttack, fight.previousEnemy === 'guarding'));
    const skill = choices[Math.floor(roll * choices.length)];
    if (skill) {
      const [kind, power, hint] = enemySkillInfo[skill.effect];
      const rider = riderInfo(skill);
      const strength = power * rider.power;
      return {
        skill, kind, name: skill.name, hint: hint + rider.hint, damage: Math.round(attack * strength), heavy: strength >= 1.8,
        healing: Math.round(hp * ((skill.effect === 'heal' ? 0.1 : 0) + rider.heal)), resist: rider.resist,
      };
    }
  }
  const style = fight.foe.style;
  const heavy = window || (!practice && !fight.heavy && roll < (style === 'echo' ? 0.38 : 0.27));
  const shield = !heavy && fight.previousEnemy !== 'guarding' && roll > (style === 'weave' ? 0.65 : 0.8);
  const magic = ((fight.seed >>> 8) % 100) < (style === 'edge' ? 35 : style === 'mirror' || style === 'ember' ? 70 : 52);
  const kind = fight.mode === 'tutorial' && fight.round === 1 ? 'physical'
    : window ? hero.card.style === 'edge' ? 'guarding' : 'magic'
    : shield ? 'guarding' : magic ? 'magic' : 'physical';
  const power = kind === 'guarding' ? 0.68 : heavy ? 2 : 1;
  const name = fight.foe.id === 'M90'
    ? kind === 'guarding' ? '缩颈待机' : kind === 'magic' ? heavy ? '震耳长鸣' : '嘎嘎声' : heavy ? '扑翅猛啄' : '啄脚踝'
    : kind === 'guarding' ? '架盾反击' : kind === 'magic' ? heavy ? '魔力重击' : '魔力弹' : heavy ? '蓄力斩' : '突进';
  const hint = kind === 'guarding' ? '护盾减伤 60%，可被穿透。' : heavy ? '重击将至，留意防御与反击。' : '常规攻击。';
  return { kind, name, hint, damage: Math.round(attack * power), heavy: power >= 1.8, healing: 0 };
}
