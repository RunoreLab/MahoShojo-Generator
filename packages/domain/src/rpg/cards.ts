import type { RpgStyle, RpgTechnique } from '@mahoshojo/contracts/rpg';
import { STYLES } from './catalog';
import { riderInfo } from './riders';
import { heroStats } from './characters';
import { CONDITIONS } from './encounters';
import { techniqueInfo } from './moves';
import type { Combat, Hero, IntentKind, Item } from './state';

export type CardKind = RpgTechnique['effect'] | 'basic' | 'strong' | 'intercept' | 'dispel'
  | 'signature' | 'dawn' | 'web';
export type BattleCard = {
  id: string; name: string; kind: CardKind; skill?: RpgTechnique;
  slot?: number; borrowed?: RpgStyle; source?: string; held?: boolean;
};
export type CardPlay = {
  index: number; target: number; as?: 'basic' | 'strong' | 'guard' | 'signature' | 'dawn' | 'web';
};
export type CardPlan = { plays: CardPlay[]; keep?: number; item?: Item };
export type CardInfo = {
  attack: number; guard: number; clash: number; counter?: IntentKind;
  hint: string; cost: number; spend: number;
};

// Attack and defence scale separately. Only equipped skills can carry riders.
type Profile = [attack: number, guard: number, clash: number, counter: IntentKind | undefined, hint: string];
const profiles: Record<CardKind, Profile> = {
  basic: [6, 4, 3, undefined, '兼顾攻防'],
  intercept: [8, 2, 3, 'physical', '迎击近攻'],
  dispel: [7, 3, 3, 'magic', '拦截魔法'],
  guard: [4, 9, 4, undefined, '对位后可触发反击条件'],
  strong: [12, 0, 2, undefined, '直击或打断合唱、星图'],
  pierce: [10, 1, 3, 'guarding', '穿透防守，能打断合唱、星图'],
  strike: [10, 2, 3, 'physical', '抢攻近身敌人'],
  reflect: [6, 4, 3, 'magic', '迎击魔法，反射来袭伤害'],
  weaken: [5, 6, 4, undefined, '削弱本路攻势'],
  charge: [6, 3, 3, undefined, '回合结束额外获得 1 能量与 1 印记'],
  burn: [6, 1, 3, 'magic', '灼烧 2 回合，刷新不叠加'],
  heal: [5, 2, 3, undefined, '恢复 5% 生命'],
  drain: [8, 1, 3, undefined, '恢复 4% 生命'],
  finish: [19, 1, 4, undefined, '终结技'],
  signature: [0, 0, 0, undefined, '流派招牌技'],
  dawn: [21, 3, 5, undefined, '半血或以下可用，穿透，下一轮封技'],
  web: [6, 3, 4, 'guarding', '只可对位倒悬蛛网，解除压制'],
};
const signatureProfiles: Record<Hero['card']['style'], Profile> = {
  mirror: [9, 9, 4, 'magic', '对位魔法，反射来袭伤害'],
  weave: [16, 7, 4, 'physical', '上轮防御后反击'],
  edge: [18, 3, 4, 'guarding', '对位防守时穿透'],
  bloom: [9, 4, 4, undefined, '生命不超过 75% 时恢复 12% 生命'],
  ember: [10, 2, 4, 'magic', '灼烧 3 回合，刷新不叠加'],
  echo: [20, 1, 4, undefined, '消耗印记集中释放'],
};

function profile([attack, guard, clash, counter, hint]: Profile): CardInfo {
  return { attack, guard, clash, counter, hint, cost: 0, spend: 0 };
}

export function cardInfo(card: BattleCard): CardInfo {
  const stats = profile(profiles[card.kind]);
  if (card.id === 'convert-guard') return { ...stats, guard: 7, attack: 2, clash: 3 };
  if (card.id === 'convert-basic') return { ...stats, guard: 1, attack: 6, clash: 2 };
  if (card.id === 'convert-strong') return { ...stats, cost: 2 };
  if (card.kind === 'dawn') return { ...stats, cost: 1, spend: 2 };
  if (card.borrowed) {
    stats.attack = Math.max(1, stats.attack - 1);
    if (card.kind === 'guard') stats.guard -= 2;
    if (card.kind === 'strong') {
      stats.attack += 3;
      stats.spend = 1;
    }
  }
  const skill = card.skill;
  if (skill) {
    if (skill.effect === 'reflect') {
      if (skill.condition === 'physical') stats.counter = 'physical';
      stats.hint = skill.condition === 'physical' ? '反射近攻' : skill.condition === 'magic' ? '反射魔法' : '反射近攻或魔法';
    }
    const info = techniqueInfo(skill);
    stats.cost = info.energy;
    stats.spend = skill.spend;
    // Adapt the single-command ratio to one of two lanes. Keep condition bonuses bounded.
    stats.attack = Math.round((stats.attack + 2 + 8 * info.bonus) * riderInfo(skill).power);
    stats.hint = [
      stats.hint, CONDITIONS[skill.condition], skill.lowHp && '生命低于一半',
      skill.exhaust && '下轮封技', skill.rider === 'ward' && '本路再减免所受伤害的 18%', skill.rider === 'mend' && '额外回复 4%',
      '冷却 ' + info.cooldown + ' 轮',
    ].filter(Boolean).join(' · ');
  }
  return stats;
}

export const cardScale = (hero: Hero, n: number) => Math.round(n * heroStats(hero).attack / 14);

// A power-oriented build already trades HP for attack. Scaling blocks with attack
// as well would erase that trade-off and make strong weapons the best shields.
function blockScale(hero: Hero, n: number) {
  const level = hero.combat?.mode === 'trial' ? hero.combat.level : hero.level;
  return Math.round(n * 1.05 ** (level - 1));
}

export function cardBonuses(hero: Hero) {
  return { attack: cardScale(hero, 3), guard: blockScale(hero, 5), heldGuard: blockScale(hero, 2), direct: cardScale(hero, 7) };
}

// A borrowed move earns a small bonus for reading its teacher's preferred opening.
// Evaluate the starting position for both lanes, even if the first card spends marks or heals.
const openings: Record<RpgStyle, {
  hint: string;
  applies: (c: Combat, target: IntentKind, hp: number, enemyHp: number) => boolean;
}> = {
  mirror: { hint: '迎击魔法', applies: (_, target) => target === 'magic' },
  weave: { hint: '上轮防御', applies: c => c.guarded },
  edge: { hint: '迎击防守', applies: (_, target) => target === 'guarding' },
  bloom: { hint: '自己生命不高于一半', applies: (c, _, hp) => c.hp * 2 <= hp },
  ember: { hint: '对手生命不高于一半', applies: (c, _, _hp, enemyHp) => c.enemyHp * 2 <= enemyHp },
  echo: { hint: '本轮开始时有至少 2 枚印记', applies: c => c.marks >= 2 },
};

export function lessonBonus(hero: Hero, card: BattleCard, target: IntentKind, enemyHp: number) {
  const c = hero.combat;
  return c && card.borrowed && openings[card.borrowed].applies(c, target, heroStats(hero).hp, enemyHp)
    ? cardScale(hero, 2) : 0;
}

export function cardStats(hero: Hero, card: BattleCard): CardInfo {
  const style = hero.card.style;
  const special = card.kind === 'signature';
  const stats = special ? profile(signatureProfiles[style]) : cardInfo(card);
  if (special) {
    stats.cost = 1;
    stats.spend = style === 'echo' ? 2 : 0;
    const branch = hero.level >= 5 ? hero.branches[0] : null;
    if (branch === 'a') {
      if (style === 'echo') stats.spend = 1;
      else if (style === 'edge') stats.cost = 0;
      else if (style === 'bloom') stats.hint = '生命不超过 75% 时恢复 14% 生命';
      else stats.guard += 4;
    }
    if (branch === 'b') {
      if (style === 'ember') stats.hint = '灼烧 4 回合，刷新不叠加';
      else {
        stats.attack += 5;
        if (style === 'bloom') stats.hint = '生命不超过 75% 时恢复 8% 生命';
        else stats.guard = Math.max(0, stats.guard - 3);
      }
    }
    stats.hint += ' · 冷却 2 轮';
  }
  if (card.borrowed) {
    stats.hint += ' · ' + openings[card.borrowed].hint + '时，对位攻击 +' + cardScale(hero, 2);
  }
  if (card.kind === 'guard' && hero.gear === 'lamp') stats.guard = Math.max(0, stats.guard - 2);
  return { ...stats, attack: cardScale(hero, stats.attack), guard: blockScale(hero, stats.guard) };
}

export function signatureCard(hero: Hero): BattleCard {
  return { id: 'signature-' + hero.card.style, name: STYLES[hero.card.style].skill, kind: 'signature', slot: 0 };
}
