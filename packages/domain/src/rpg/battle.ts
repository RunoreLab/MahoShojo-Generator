import { turnText } from './journey';
import { gain, heroStats } from './characters';
import { clamp, enemyStats, intentFor, nextSeed, ROUND_LIMIT, trialGoal, type Intent } from './encounters';
import { movesFor, type Move } from './moves';
import type { BattleResult, Combat, Hero } from './state';

export type Command = Move & {
  damage: number; received: number; healed: number; restored: number;
  energyAfter: number; marksAfter: number; notes: string[];
};

function resolve(hero: Hero, c: Combat, intent: Intent, move: Move) {
  const { attack, hp } = heroStats(hero);
  const foe = enemyStats(c);
  const special = intent.special;
  const notes: string[] = [];
  const disrupt = Boolean(move.interrupt || (special === 'theft' && c.energy + move.energy <= 0) || (special === 'song' || special === 'chart') && (move.id === 'strong' || move.pierce)
    || special === 'erase' && move.id === 'basic' || (special === 'pincer' || special === 'star') && move.id === 'guard');
  const boss = c.mode === 'boss' || c.mode === 'master';
  const web = boss && c.foe.id === 'C05';
  const broken = web ? c.broken || move.id === 'web' : (special === 'pincer' || special === 'star') && move.id === 'guard';
  if (disrupt) notes.push(move.id === 'web' ? '蛛网破裂' : broken && !web ? '诱敌扑空，下回合增伤 25%' : '打断成功');
  const reflected = move.reflect ? Math.min(attack * move.reflect, intent.damage * 0.95) : 0;
  const pierce = move.pierce || (special === 'erase' && move.id === 'basic');
  const guard = intent.kind === 'guarding' && !pierce;
  const execute = hero.level >= 25 && hero.branches[2] === 'b' && c.enemyHp * 3 <= foe.hp;
  const multiplier = (guard ? 0.4 : 1) * (1 - (intent.resist ?? 0)) * (web && !broken ? 0.56 : 1)
    * (c.broken && !web ? 1.25 : 1) * (execute ? 1.28 : 1);
  const burn = Math.max(c.burn, move.burn ?? 0);
  const direct = Math.min(c.enemyHp, Math.round((attack * move.power + reflected) * multiplier));
  const scorch = burn > 0 ? Math.min(c.enemyHp - direct, Math.round(attack * 0.4)) : 0;
  const damage = direct + scorch;
  if (scorch) notes.push('含灼烧 ' + scorch);
  if (web && !broken) notes.push('蛛网压制');
  if (execute && move.power) notes.push('决胜');
  const energy = clamp(c.energy + move.energy, 3);
  const marksAfter = clamp(c.marks + move.marks, 3);
  const resonance = c.mode === 'trial' && move.id === 'signature' ? 0.1 : 0;
  if (resonance) notes.push('试炼共鸣');
  const healed = Math.min(hp - c.hp, Math.round(hp * ((move.heal ?? 0) + resonance)));
  const stopped = disrupt || damage >= c.enemyHp;
  const stolen = !stopped && special === 'theft' ? energy : 0;
  const drained = !stopped && intent.skill?.effect === 'drain' ? Math.min(1, energy) : stolen;
  const energyAfter = energy - drained;
  if (drained) notes.push('失去 ' + drained + ' 能量');
  const restored = stopped ? 0 : Math.min(foe.hp - c.enemyHp + damage, intent.healing + Math.round(stolen * foe.attack * 0.25));
  const resistance = (move.resist ?? 0) * (intent.skill?.effect === 'pierce' ? 0.5 : 1);
  const incoming = stopped ? 0 : Math.round((intent.damage + stolen * foe.attack * 0.35) * (1 - resistance));
  const absorbed = Math.min(incoming, c.barrier);
  if (absorbed) notes.push('护身抵挡 ' + absorbed);
  const wouldFall = incoming - absorbed >= c.hp + healed;
  const saved = wouldFall && !c.savedOnce && hero.level >= 25 && hero.branches[2] === 'a';
  const received = Math.min(c.hp + healed - Number(saved), incoming - absorbed);
  if (saved) notes.push('不屈保留 1 生命');
  const exhausted = Boolean(move.exhaust || !stopped && (special === 'song' || intent.skill?.effect === 'weaken'));
  if (exhausted) notes.push('下回合技能封锁');
  const command: Command = { ...move, damage, received, healed, restored, energyAfter, marksAfter, notes };
  return { command, saved, absorbed, exhausted, broken, stopped, burn, disrupt };
}

export function actionsFor(hero: Hero): Command[] {
  const c = hero.combat;
  if (!c || c.cards) return [];
  const intent = intentFor(hero);
  return movesFor(hero, c, intent).map((move) => resolve(hero, c, intent, move).command);
}

export function winReward(hero: Hero, fight: Pick<Combat, 'foe' | 'level' | 'mode'>) {
  const first = !hero.records.some((r) => r.foeId === fight.foe.id && r.mode === fight.mode && r.wins > 0);
  const diff = fight.level - hero.level;
  const factor = diff < -2 ? 0.2 : [0.6, 0.8, 1, 1.32, 1.75][clamp(diff + 2, 4)];
  const tutorial = fight.mode === 'tutorial';
  const extra = first && ['boss', 'trial', 'master'].includes(fight.mode);
  const xp = tutorial ? first ? 100 : 0 : Math.round(100 * factor) + (extra ? 100 : 0);
  const discovery = first && fight.mode === 'duel' && fight.foe.origin === 'preset';
  const coins = tutorial ? first ? 20 : 0 : Math.round(20 * factor) + (extra ? 60 : discovery ? 10 : 0);
  return { xp: hero.level >= 30 ? 0 : xp, coins, firstClear: first };
}

export function settle(hero: Hero, c: Combat, outcome: BattleResult['outcome'], summary: string): Hero {
  const win = outcome === 'win';
  const reward = win ? winReward(hero, c) : {
    xp: outcome === 'loss' && c.round >= 3 && hero.level < 30 && c.mode !== 'tutorial' ? 15 : 0,
    coins: 0, firstClear: false,
  };
  const match = (r: Hero['records'][number]) => r.mode === c.mode && r.foeId === c.foe.id;
  const past = hero.records.find(match);
  const record = {
    mode: c.mode, foeId: c.foe.id, name: c.foe.name,
    wins: Math.min(1_000_000_000, (past?.wins ?? 0) + Number(win)),
    losses: Math.min(1_000_000_000, (past?.losses ?? 0) + Number(outcome === 'loss')),
    firstLevel: past?.wins ? past.firstLevel : hero.level,
    fastest: win ? Math.min(c.round, past?.fastest ?? ROUND_LIMIT) : past?.fastest ?? null,
    highest: win ? Math.max(c.level, past?.highest ?? 0) : past?.highest ?? null,
  };
  const records = outcome === 'retreat' ? hero.records : [record, ...hero.records.filter((r) => !match(r))];
  // Only custom duels can grow without bound. Preserve the first-clear stamps of all 25 presets.
  if (records.length > 128) {
    const disposable = records.map((r) => r.mode === 'duel' && /^(ai|manual)-/.test(r.foeId)).lastIndexOf(true);
    if (disposable >= 0) records.splice(disposable, 1);
  }
  const result: BattleResult = {
    ...reward, outcome, mode: c.mode, name: c.foe.name, foeId: c.foe.id, level: c.level, previousLevel: hero.level,
    rounds: c.round - Number(outcome === 'retreat'), logs: c.logs, summary,
  };
  return gain({ ...hero, combat: null, records, result }, reward.xp, reward.coins);
}

export function playTurn(hero: Hero, id: string): Hero {
  const c = hero.combat;
  if (!c) throw new Error('本场战斗已结束。');
  if (id === 'retreat') return settle(hero, c, 'retreat', '已安全撤退。消耗的道具不会返还。');
  if (c.cards) throw new Error('手牌战斗请先配置对位并确认出牌。');
  const intent = intentFor(hero);
  const move = movesFor(hero, c, intent).find((option) => option.id === id);
  if (!move || move.reason) throw new Error(move?.reason || '无效的战斗指令。');
  const { command: hit, saved, absorbed, exhausted, broken, stopped, burn, disrupt } = resolve(hero, c, intent, move);
  const flavor = turnText(hero, c, intent, id, disrupt);
  const description = [
    '第 ' + c.round + ' 回合 · ' + move.name + ' 造成 ' + hit.damage + ' 伤害',
    hit.healed && '恢复 ' + hit.healed + ' 生命',
    c.foe.name + '的' + intent.name + (stopped ? '未能出手' : '造成 ' + hit.received + ' 伤害'),
    hit.restored && '对手恢复 ' + hit.restored + ' 生命', ...hit.notes,
  ].filter(Boolean).join('，') + '。' + flavor;
  const next: Combat = {
    ...c, seed: nextSeed(c.seed),
    hp: c.hp + hit.healed - hit.received, enemyHp: c.enemyHp - hit.damage + hit.restored,
    energy: hit.energyAfter, marks: hit.marksAfter,
    guarded: id === 'guard', exhausted, broken, savedOnce: c.savedOnce || saved,
    cooldowns: c.cooldowns.map((n, slot) => slot === move.slot ? move.cooldown ?? 0 : Math.max(0, n - 1)),
    barrier: c.barrier - absorbed, burn: Math.max(0, burn - 1), usedItem: c.usedItem || Boolean(move.item),
    lastAttack: id === 'guard' ? 'guarding' : move.item && !move.power ? null : move.slot === undefined ? 'physical' : 'magic',
    previousEnemy: intent.kind, heavy: intent.heavy,
    triggerCount: c.triggerCount + Number(id === 'signature'),
    enemyMarks: stopped ? c.enemyMarks : intent.skill?.effect === 'charge' ? 3
      : clamp(c.enemyMarks + (intent.skill ? -intent.skill.spend : 1), 3),
    enemyExhausted: Boolean(!stopped && intent.skill?.exhaust),
    logs: [...c.logs, description].slice(-ROUND_LIMIT),
  };
  const updated = move.item ? { ...hero, bag: { ...hero.bag, [move.item]: hero.bag[move.item] - 1 } } : hero;
  if (next.enemyHp === 0) {
    if (c.mode === 'trial' && next.triggerCount < trialGoal(c.level)) {
      return settle(updated, next, 'loss', '战胜了倒影，还需在获胜前施展 ' + trialGoal(c.level) + ' 次招牌技。');
    }
    return settle(updated, next, 'win', '以「' + hit.name + '」收尾，剩余 ' + next.hp + ' 生命。');
  }
  if (!next.hp) return settle(updated, next, 'loss', '对手还剩 ' + next.enemyHp + ' 生命。留意重击前兆，防御也能积攒能量。');
  if (c.round === ROUND_LIMIT) return settle(updated, next, 'loss', '达到 18 回合上限。试试用强攻或穿透打开局面。');
  return { ...updated, combat: { ...next, round: c.round + 1 } };
}
