import type { RpgTechnique } from '@mahoshojo/contracts/rpg';
import { riderInfo } from './riders';
import { ITEMS, STYLES } from './catalog';
import { hasTrial, heroStats, techniques } from './characters';
import { CONDITIONS, meetsCondition, type Intent } from './encounters';
import type { Combat, Hero, Item } from './state';

export type Move = {
  id: string; name: string; detail: string; reason?: string;
  power: number; energy: number; marks: number; slot?: number; item?: Item;
  resist?: number; pierce?: boolean; heal?: number; burn?: number;
  exhaust?: boolean; reflect?: number; cooldown?: number; interrupt?: boolean;
};

const abilities: Record<RpgTechnique['effect'], {
  name: string; power: number; resist?: number; pierce?: boolean; heal?: number; burn?: number; reflect?: number;
}> = {
  strike: { name: '迅击', power: 1.65 },
  guard: { name: '护盾 · 减伤 70%', power: 0.74, resist: 0.7 },
  reflect: { name: '折回攻势 · 减伤 65%', power: 0, resist: 0.65, reflect: 1.6 },
  heal: { name: '回复 15% 生命', power: 0.76, heal: 0.15 },
  charge: { name: '蓄势 · 获得 2 能量', power: 0.85 },
  pierce: { name: '无视护盾', power: 1.55, pierce: true },
  burn: { name: '灼烧 3 回合', power: 0.94, burn: 3 },
  weaken: { name: '削弱 · 减伤 48%', power: 1.04, resist: 0.48 },
  drain: { name: '汲取 · 回复 9% 生命', power: 1.12, heal: 0.09 },
  finish: { name: '终结', power: 2.65 },
};

export function techniqueInfo(skill: RpgTechnique) {
  const base = abilities[skill.effect];
  const energy = skill.effect === 'charge' ? 0 : skill.effect === 'finish' ? 2 : 1;
  // All conditions may be combined. Bound the compensation regardless of how many the model supplies.
  const bonus = Math.min(0.55, 0.1 * skill.spend + 0.16 * Number(skill.condition !== 'any')
    + 0.22 * Number(skill.lowHp) + 0.2 * Number(skill.exhaust));
  const requirements = [
    CONDITIONS[skill.condition] || (skill.effect === 'reflect' ? '对手进攻' : ''),
    skill.lowHp ? '生命低于一半' : '',
    skill.spend ? '消耗 ' + skill.spend + ' 枚印记' : '',
    skill.exhaust ? '下回合禁用技能' : '',
  ].filter(Boolean);
  const rider = riderInfo(skill);
  const power = (base.power + bonus) * rider.power;
  const reflect = base.reflect && base.reflect * rider.power;
  const cooldown = skill.effect === 'finish' ? 3 : 2;
  const description = [base.name, reflect ? '反射至多 ' + Math.round(reflect * 100) + '% 攻击' + (power ? '，额外威力 ' + Math.round(power * 100) + '%' : '') : '威力 ' + Math.round(power * 100) + '%',
    rider.hint, ...requirements].filter(Boolean).join(' · ');
  return {
    ...base, power, energy, cooldown, description, reflect, bonus,
    resist: rider.resist ? 1 - (1 - (base.resist ?? 0)) * (1 - rider.resist) : base.resist,
    heal: rider.heal ? (base.heal ?? 0) + rider.heal : base.heal,
  };
}

function signature(hero: Hero, c: Combat, intent: Intent): Move {
  const { style } = hero.card;
  const { skill: name, hint: detail } = STYLES[style];
  const a = hero.level >= 5 && hero.branches[0] === 'a';
  const b = hero.level >= 5 && hero.branches[0] === 'b';
  const base = { id: 'signature', name, detail, slot: 0, energy: -1, marks: 0, cooldown: 2 };
  switch (style) {
    case 'mirror': return { ...base, power: 0, reflect: a ? 1.45 : b ? 2.05 : 1.65, resist: a ? 0.85 : b ? 0.55 : 0.7,
      reason: intent.kind === 'magic' ? undefined : '需要对手施放魔法' };
    case 'weave': return { ...base, power: a ? 1.8 : b ? 2.4 : 2.1, resist: a ? 0.5 : b ? 0 : 0.2,
      reason: c.guarded ? undefined : '上一回合须选防御' };
    case 'edge': return { ...base, power: b ? 2.75 : 2.3, pierce: true, energy: a ? 0 : -1,
      reason: intent.kind === 'guarding' ? undefined : '需要对手防守' };
    case 'ember': return { ...base, power: 1.02, burn: b ? 4 : 3, resist: a ? 0.35 : 0 };
    case 'bloom': return { ...base, power: b ? 1.65 : 1.02, heal: a ? 0.23 : b ? 0.15 : 0.18,
      reason: c.hp * 100 <= heroStats(hero).hp * 75 ? undefined : '生命降至 75% 时可用' };
    case 'echo': return { ...base, power: b ? 2.98 : 2.43, marks: a ? -1 : -2 };
  }
}

export function movesFor(hero: Hero, c: Combat, intent: Intent): Move[] {
  const guard = hero.gear === 'lamp' ? 0.57 : 0.65;
  const moves: Move[] = [
    { id: 'basic', name: '普通攻击', detail: '积攒 1 枚印记', power: 1, energy: 1, marks: 1 },
    { id: 'guard', name: '防御', detail: '减伤 ' + Math.round(guard * 100) + '% · 积攒 1 枚印记',
      power: 0.25, resist: guard, energy: 1, marks: 1 },
    { id: 'strong', name: '强攻', detail: '集中能量重击', power: 2.19, energy: -2, marks: 0 },
    signature(hero, c, intent),
  ];
  if (intent.special === 'web') moves.unshift({
    id: 'web', name: '击破蛛网', detail: '举起武器，彻底拆除头顶的束缚。', power: 0.6, energy: 1, marks: 1, pierce: true, interrupt: true,
  });
  for (const skill of techniques(hero.card)) {
    if (skill.level > hero.level || !hero.techniques.includes(skill.slot)) continue;
    const info = techniqueInfo(skill);
    const reason = !meetsCondition(skill, intent.kind, c.guarded) ? '需要' + (CONDITIONS[skill.condition] || '对手进攻')
      : skill.lowHp && c.hp * 2 >= heroStats(hero).hp ? '生命须低于一半' : undefined;
    moves.push({
      ...info, id: 'skill-' + skill.slot, slot: skill.slot, name: skill.name,
      detail: info.description, energy: skill.effect === 'charge' ? 2 : -info.energy,
      marks: -skill.spend, reason, exhaust: skill.exhaust,
    });
  }
  if (hasTrial(hero, 10)) moves.push({
    id: 'dawn', name: '破晓', detail: '绝境技 · 无视护盾，下回合禁用技能。', slot: 5, cooldown: 4,
    power: 2.84, energy: -1, marks: -2, exhaust: true, pierce: true,
    reason: c.hp * 2 <= heroStats(hero).hp ? undefined : '生命降至一半时可用',
  });
  for (const item of Object.keys(ITEMS) as Item[]) {
    if (!hero.bag[item]) continue;
    const effect = { potion: { heal: 0.2 }, tonic: { resist: 0.5 }, bomb: { pierce: true, interrupt: true } }[item];
    moves.push({
      ...effect, id: item, item, name: ITEMS[item].name, detail: item === 'potion' ? '恢复 20% 生命，适合在对手守势时使用。'
        : item === 'tonic' ? '回满能量和印记，本回合减伤一半。' : ITEMS[item].hint,
      power: item === 'bomb' ? 0.9 : 0, energy: item === 'tonic' ? 3 : 0, marks: item === 'tonic' ? 3 : 0,
      reason: c.usedItem ? '本场已经使用过道具' : undefined,
    });
  }
  return moves.map((move) => {
    const slot = move.slot;
    const reason = slot !== undefined && c.exhausted ? '本回合技能被封锁'
      : slot !== undefined && c.cooldowns[slot] ? '冷却 ' + c.cooldowns[slot] + ' 回合'
        : move.reason || (c.marks + move.marks < 0 ? '需要 ' + -move.marks + ' 枚印记'
          : c.energy + move.energy < 0 ? '需要 ' + -move.energy + ' 点能量' : undefined);
    return { ...move, reason };
  });
}
