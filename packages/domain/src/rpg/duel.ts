import { settle } from './battle';
import { riderInfo } from './riders';
import { ITEMS } from './catalog';
import { heroStats } from './characters';
import { cardBonuses, cardScale, cardStats, lessonBonus, type BattleCard, type CardInfo, type CardPlan } from './cards';
import { clamp, CONDITIONS, enemyStats, meetsCondition, nextSeed, ROUND_LIMIT, trialGoal } from './encounters';
import { cardTable, deal, type EnemyCard } from './table';
import type { Combat, Hero } from './state';

type Lane = {
  target: number; damage: number; received: number; success: boolean; clash: number; reason?: string;
};
export type CardPreview = {
  reason?: string; damage: number; received: number; healed: number; restored: number;
  energyAfter: number; marksAfter: number; notes: string[]; lanes: Lane[];
};
type Table = ReturnType<typeof cardTable>;
type Choice = { card: BattleCard; stats: CardInfo };

function requirement(hero: Hero, card: BattleCard, foe?: EnemyCard) {
  const c = hero.combat!;
  if (card.slot !== undefined) {
    if (c.exhausted) return '本轮技能被封锁';
    if (c.cooldowns[card.slot]) return '冷却 ' + c.cooldowns[card.slot] + ' 轮';
  }
  if (card.kind === 'web' && foe?.special !== 'web') return '需要对位倒悬蛛网';
  if (card.kind === 'signature' || card.kind === 'dawn') {
    if (!foe) return '转化技需要对位敌牌';
    if (card.kind === 'dawn') return c.hp * 2 > heroStats(hero).hp ? '生命不高于一半时可用' : undefined;
    switch (hero.card.style) {
      case 'weave': if (!c.guarded) return '需要上一轮防御'; break;
      case 'mirror': if (foe.kind !== 'magic') return '需要对位魔法'; break;
      case 'edge': if (foe.kind !== 'guarding') return '需要对位防守'; break;
      case 'bloom': if (c.hp * 4 > heroStats(hero).hp * 3) return '生命不高于 75% 时可用'; break;
    }
  }
  const skill = card.skill;
  if (skill && !meetsCondition(skill, foe?.kind ?? null, c.guarded)) {
    return '需要' + (CONDITIONS[skill.condition] || '对位攻击');
  }
  if (skill?.lowHp && c.hp * 2 >= heroStats(hero).hp) return '生命低于一半时可用';
}

function arrange(hero: Hero, table: Table, plan: CardPlan, lanes: Lane[]) {
  const c = hero.combat!;
  const choices: (Choice | undefined)[] = [undefined, undefined, undefined];
  const { plays, keep, item } = plan;
  const slots = new Set<number>();
  let energy = c.energy;
  let marks = c.marks;
  let reason: string | undefined;
  const valid = (i: number) => Number.isInteger(i) && i >= 0 && i < table.hand.length;
  if (item !== undefined) {
    if (!table.items.some(it => it.id === item)) reason = '本场道具已使用或没有库存';
    else if (plays.length || keep !== undefined) reason = '使用道具时不能出牌或留牌';
  } else if (plays.length !== 2) reason = '请选择两张手牌，分配到不同位置';
  if (keep !== undefined && (!valid(keep) || plays.some(p => p.index === keep))) reason = '只能保留一张未出的手牌';
  for (const { index, target, as } of plays) {
    if (!valid(index) || !Number.isInteger(target) || target < 0 || target > 2
      || choices[target] || plays.filter(p => p.index === index).length !== 1) {
      reason = '手牌或目标重复、越界';
      break;
    }
    const card = as === undefined ? table.hand[index] : table.conversions.find(v => v.kind === as);
    if (!card) { reason = '当前无法进行此转化'; break; }
    const stats = cardStats(hero, card);
    const lane = lanes[target];
    choices[target] = { card, stats };
    energy -= stats.cost;
    marks -= stats.spend;
    lane.reason = requirement(hero, card, table.enemies[target]);
    if (card.slot !== undefined) {
      if (slots.has(card.slot)) lane.reason = '同一技能每轮只能使用一次';
      slots.add(card.slot);
    }
    if (!lane.reason && energy < 0) lane.reason = '本轮能量不足';
    if (!lane.reason && marks < 0) lane.reason = '本轮印记不足';
    if (lane.reason) reason = lane.reason;
  }
  return { choices, energy, marks, reason };
}

function interrupts(foe: EnemyCard, card: BattleCard | undefined, energy: number) {
  switch (foe.special) {
    case 'song': case 'chart': return card?.kind === 'strong' || card?.kind === 'pierce' || card?.kind === 'dawn';
    case 'pincer': case 'star': return card?.kind === 'guard';
    case 'web': return card?.kind === 'web';
    case 'theft': return energy === 0;
    case 'erase': return card?.kind === 'basic';
    default: return false;
  }
}

function resolve(hero: Hero, plan: CardPlan, table: Table) {
  const c = hero.combat!;
  const { attack, hp } = heroStats(hero);
  const bonuses = cardBonuses(hero);
  const foeStats = enemyStats(c);
  const [lead] = table.enemies;
  const { item } = plan;
  const lanes: Lane[] = [0, 1, 2].map(target => ({
    target, damage: 0, received: 0, clash: 0, success: false,
  }));
  const { choices, reason, energy, marks } = arrange(hero, table, plan, lanes);
  const notes: string[] = [];
  const style = hero.card.style;
  const signature = choices.some(v => v?.card.kind === 'signature');
  const disrupted = item === 'bomb' || interrupts(lead, choices[0]?.card, energy);
  const web = (c.mode === 'boss' || c.mode === 'master') && c.foe.id === 'C05';
  const opening = disrupted && (lead.special === 'pincer' || lead.special === 'star');
  const broken = web ? c.broken || choices[0]?.card.kind === 'web' : opening;
  const execute = hero.level >= 25 && hero.branches[2] === 'b' && c.enemyHp * 3 <= foeStats.hp;
  const bonus = (execute ? 1.28 : 1) * (web ? broken ? 1 : 0.56 : c.broken ? 1.25 : 1);
  const stolen = lead.special === 'theft' && !disrupted ? Math.max(0, energy) : 0;
  if (disrupted) notes.push(opening ? '诱敌扑空，下轮增伤 25%' : '打断成功');
  if (web && !broken) notes.push('蛛网压制');
  if (execute) notes.push('决胜');
  if (c.broken && !web) notes.push('破绽增伤 25%');

  let damage = 0;
  let received = 0;
  let healed = 0;
  let restored = 0;
  let burn = c.burn;
  let charged = 0;
  let barrier = c.barrier;
  let exhausted = false;
  const cooldowns = c.cooldowns.map(n => item === 'tonic' ? 0 : Math.max(0, n - 1));
  if (item === 'tonic' && c.cooldowns.some(n => n > 1)) notes.push('清除技能冷却');
  function heal(ratio: number) {
    healed += Math.min(hp - c.hp - healed + received, Math.round(hp * ratio));
  }
  function hit(amount: number) {
    const dealt = Math.min(c.enemyHp - damage + restored, Math.round(amount));
    damage += dealt;
    return dealt;
  }
  function effects(card: BattleCard) {
    const special = card.kind === 'signature';
    if (special && c.mode === 'trial') heal(0.1);
    if (special && style === 'bloom') heal(hero.level < 5 ? 0.12 : hero.branches[0] === 'a' ? 0.14 : 0.08);
    if (special && style === 'ember') burn = Math.max(burn, hero.level >= 5 && hero.branches[0] === 'b' ? 4 : 3);
    if (card.kind === 'heal') heal(0.05);
    if (card.kind === 'drain') heal(0.04);
    if (card.skill?.rider === 'mend') heal(0.04);
    if (card.kind === 'burn') burn = Math.max(burn, 2);
    if (card.kind === 'charge') charged++;
    if (card.slot !== undefined) cooldowns[card.slot] = card.kind === 'finish' ? 3 : card.kind === 'dawn' ? 4 : 2;
    if (card.skill?.exhaust || card.kind === 'dawn') exhausted = true;
  }
  if (item === 'potion') heal(0.2);
  if (item === 'bomb') lanes[0].damage = hit(attack * 0.9);

  for (const [i, enemy] of table.enemies.entries()) {
    const lane = lanes[i];
    const play = choices[i];
    let incoming = enemy.damage + (i === 0 ? Math.round(stolen * foeStats.attack * 0.35) : 0);
    if (play) {
      const { stats, card } = play;
      effects(card);
      const counters = stats.counter === enemy.kind;
      lane.clash = stats.clash + (counters ? 2 : 0);
      lane.success = lane.clash >= enemy.clash;
      const pierce = card.kind === 'pierce' || card.kind === 'dawn' || card.kind === 'web'
        || card.kind === 'signature' && style === 'edge' || enemy.special === 'erase' && disrupted;
      const reflect = card.skill?.effect === 'reflect' ? enemy.kind !== 'guarding'
        : enemy.kind === 'magic' && (card.kind === 'reflect' || card.kind === 'signature' && style === 'mirror');
      const cap = card.kind === 'signature' ? 6 : card.borrowed ? 2 : 3;
      const reflected = reflect ? Math.round(Math.min(incoming * 0.4, cardScale(hero, cap))
        * (card.skill ? riderInfo(card.skill).power : 1)) : 0;
      const learned = lessonBonus(hero, card, enemy.kind, foeStats.hp);
      if (learned) notes.push(card.name + '借招增攻 ' + learned);
      const power = stats.attack + (lane.success ? bonuses.attack : 0) + reflected + learned;
      const guard = enemy.kind === 'guarding' && !pierce ? 0.4 : 1;
      lane.damage = hit(power * guard * (1 - (enemy.resist ?? 0)) * bonus);
      const prepared = card.held && counters ? bonuses.heldGuard : 0;
      if (prepared) notes.push(card.name + '留牌防护 +' + prepared);
      const block = stats.guard + (lane.success ? bonuses.guard : 0) + prepared;
      incoming = Math.max(0, incoming - Math.round(block * (enemy.skill?.effect === 'pierce' ? 0.5 : 1)));
      if (card.skill?.rider === 'ward') incoming = Math.round(incoming * 0.82);
    }
    lane.received = item === 'bomb' || i === 0 && disrupted ? 0 : item ? Math.round(incoming / 2) : incoming;
  }

  // Only countered damage can stop an attack before it lands. A direct strike
  // cannot rescue a hero who would already have fallen to the open lane.
  const stopped = damage >= c.enemyHp;
  const acted = !stopped && !disrupted;
  if (acted) {
    restored = Math.min(foeStats.hp - c.enemyHp + damage, lead.healing + Math.round(stolen * foeStats.attack * 0.25));
    if (lead.special === 'song' || lead.skill?.effect === 'weaken') exhausted = true;
  }
  let saved = false;
  for (const lane of lanes.slice(0, 2)) {
    if (stopped) lane.received = 0;
    const absorbed = Math.min(lane.received, barrier);
    barrier -= absorbed;
    const remaining = c.hp + healed - received;
    const incoming = Math.min(remaining, lane.received - absorbed);
    if (remaining > 0 && incoming === remaining && !c.savedOnce && hero.level >= 25 && hero.branches[2] === 'a') saved = true;
    lane.received = Math.min(incoming, Math.max(0, remaining - Number(saved)));
    received += lane.received;
  }
  if (saved) notes.push('不屈保留 1 生命');
  if (barrier < c.barrier) notes.push('护身抵挡 ' + (c.barrier - barrier));
  const direct = choices[2];
  const alive = c.hp + healed > received;
  if (direct && alive && !stopped) {
    effects(direct.card);
    lanes[2].damage = hit((direct.stats.attack + bonuses.direct) * bonus);
  } else if (direct) notes.push(stopped ? '对位已击败对手' : '未能打出直击');
  if (alive && burn > 0) {
    const scorch = hit(cardScale(hero, 3));
    if (scorch) notes.push('灼烧 ' + scorch);
  }
  if (exhausted) notes.push('下轮封技');
  const drain = acted ? lead.skill?.effect === 'drain' ? Math.min(1, energy) : stolen : 0;
  if (drain > 0) notes.push('失去 ' + drain + ' 能量');
  const energyAfter = item === 'tonic' ? 3 : clamp(energy - drain + 1 + charged, 3);
  const marksAfter = item === 'tonic' ? 3 : clamp(marks + 1 + charged, 3);
  const triggerCount = c.triggerCount + Number(signature);
  if (c.mode === 'trial' && damage >= c.enemyHp + restored && triggerCount < trialGoal(c.level)) {
    notes.push('招牌技次数不足，击败倒影仍会失败');
  }
  const preview: CardPreview = { reason, lanes, notes, damage, received, healed, restored, energyAfter, marksAfter };
  const changes: Partial<Combat> = {
    hp: c.hp + healed - received, enemyHp: c.enemyHp - damage + restored,
    energy: energyAfter, marks: marksAfter, savedOnce: c.savedOnce || saved,
    exhausted, barrier, broken, cooldowns, burn: Math.max(0, burn - 1), triggerCount,
    guarded: choices.slice(0, 2).some(v => v?.card.kind === 'guard'),
    heavy: lead.heavy, previousEnemy: lead.kind, usedItem: c.usedItem || Boolean(item),
    lastAttack: item && item !== 'bomb' ? null : choices[0]?.card.kind === 'guard' ? 'guarding'
      : choices.some(v => v?.card.slot !== undefined) ? 'magic' : 'physical',
    enemyExhausted: acted && Boolean(lead.skill?.exhaust),
    enemyMarks: !acted ? c.enemyMarks : lead.skill?.effect === 'charge' ? 3
      : clamp(c.enemyMarks + (lead.skill ? -lead.skill.spend : 1), 3),
  };
  return { changes, preview, choices };
}

export function previewPlan(hero: Hero, plan: CardPlan) {
  return resolve(hero, plan, cardTable(hero)).preview;
}

// Only suggest a change to this turn's actual plays. Never inspect the draw order,
// roll a new seed, or recommend surviving a turn that would already end in a loss.
function lossReview(hero: Hero, plan: CardPlan, table: Table, choices: (Choice | undefined)[], left: number) {
  const c = hero.combat!;
  const direct = plan.plays.find(p => p.target === 2);
  const reason = '对手还剩 ' + left + ' 生命。' + (direct ? '没能撑到直击出手。' : '');
  if (plan.item) return reason + '使用道具会占用整轮，留意两路合计承伤。';
  function alternative(plays: CardPlan['plays'], action: string) {
    const { changes, preview } = resolve(hero, { ...plan, plays }, table);
    if (preview.reason || !changes.hp || (changes.enemyHp && c.round === ROUND_LIMIT)) return;
    if (!changes.enemyHp && c.mode === 'trial' && (changes.triggerCount ?? 0) < trialGoal(c.level)) return;
    return reason + '若' + action + '，本轮' + (changes.enemyHp ? '可保留 ' + changes.hp + ' 生命。' : '就能击败对手。');
  }
  if (direct) {
    const other = plan.plays.find(p => p !== direct)!;
    const target = 1 - other.target;
    const enemy = table.enemies[target].name;
    const redirect = alternative([other, { ...direct, target }], '把直击的「' + choices[2]!.card.name + '」改接「' + enemy + '」')
      ?? alternative([other, { index: direct.index, target, as: 'guard' }], '把直击那张牌转为防御，改接「' + enemy + '」');
    if (redirect) return redirect;
  }
  const [a, b] = plan.plays;
  return alternative([{ ...a, target: b.target }, { ...b, target: a.target }], '交换两张牌的位置')
    ?? reason + '留意交锋加成和直击前的承伤。';
}

export function playCards(hero: Hero, plan: CardPlan | 'retreat'): Hero {
  const c = hero.combat;
  if (!c?.cards) throw new Error('当前没有手牌战斗。');
  if (plan === 'retreat') return settle(hero, c, 'retreat', '已安全撤退。消耗的道具不会返还。');
  const table = cardTable(hero);
  const { preview, changes, choices } = resolve(hero, plan, table);
  if (preview.reason) throw new Error(preview.reason);
  const { item, keep } = plan;
  const actions = item ? ITEMS[item].name : choices.map((choice, i) =>
    choice && choice.card.name + (i === 2 ? '直击' : '对位' + table.enemies[i].name + (preview.lanes[i].success ? '成功' : '未达门槛')),
  ).filter(Boolean).join('、');
  const row = [
    '第 ' + c.round + ' 回合 · ' + actions, '造成 ' + preview.damage + ' 伤害', '承伤 ' + preview.received,
    preview.healed && '恢复 ' + preview.healed, preview.restored && '敌方恢复 ' + preview.restored,
    keep !== undefined && '保留' + table.hand[keep].name, ...preview.notes,
  ].filter(Boolean).join('，') + '。';
  const next = { ...c, ...changes, logs: [...c.logs, row] };
  const updated = item ? { ...hero, bag: { ...hero.bag, [item]: hero.bag[item] - 1 } } : hero;
  if (!next.enemyHp) {
    if (c.mode === 'trial' && next.triggerCount < trialGoal(c.level)) {
      return settle(updated, next, 'loss', '需要在击败倒影前施展 ' + trialGoal(c.level) + ' 次招牌技。');
    }
    return settle(updated, next, 'win', '胜利时剩余 ' + next.hp + ' 生命。');
  }
  if (!next.hp) return settle(updated, next, 'loss', lossReview(hero, plan, table, choices, next.enemyHp));
  if (c.round >= ROUND_LIMIT) return settle(updated, next, 'loss', '达到回合上限。试试留一张强攻，在攻势较弱时直击。');
  return { ...updated, combat: {
    ...next, round: c.round + 1, seed: nextSeed(c.seed), cards: deal(c.cards, keep),
  } };
}
