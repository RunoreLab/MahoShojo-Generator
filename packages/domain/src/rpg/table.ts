import { ITEMS } from './catalog';
import { hasTrial } from './characters';
import { signatureCard, type BattleCard } from './cards';
import { deckFor } from './deck';
import { duelEnemyStats, enemyStats, intentFor, nextSeed, startBattle, type Encounter, type Intent } from './encounters';
import type { CardPiles, Combat, Hero, Item } from './state';

// The saved indices distinguish physical copies. A held card never re-enters the shuffle.
export function deal(piles: CardPiles, keep?: number): CardPiles {
  const hand = keep === undefined ? [] : [piles.hand[keep]];
  let draw = [...piles.draw];
  let discard = [...piles.discard, ...piles.hand.filter((_, i) => i !== keep)];
  let seed = piles.seed;
  while (hand.length < 4) {
    if (!draw.length) {
      if (!discard.length) throw new Error('牌组不完整。');
      draw = discard;
      discard = [];
      for (let i = draw.length - 1; i > 0; i--) {
        seed = nextSeed(seed);
        const j = Math.floor(seed / 0x1_0000_0000 * (i + 1));
        [draw[i], draw[j]] = [draw[j], draw[i]];
      }
    }
    hand.push(draw.pop()!);
  }
  return { seed, hand, draw, discard, ...(keep === undefined ? {} : { held: true }) };
}

export function startDuel(hero: Hero, target: Encounter): Hero {
  const slot = startBattle(hero, target);
  const c = slot.combat!;
  const cards = deal({ seed: (c.seed ^ 0x94ba2361) >>> 0, hand: [], draw: [], discard: deckFor(hero).map((_, i) => i) });
  if (c.mode === 'tutorial') {
    // Fixed opening: the two responses and the choice between a block and a direct hit.
    const order = [...cards.draw, ...cards.hand];
    cards.hand = [0, 2, 4, 9];
    cards.draw = order.filter(n => !cards.hand.includes(n));
  }
  return { ...slot, combat: { ...c, enemyHp: duelEnemyStats(c).hp, cards } };
}

export type EnemyCard = Intent & { clash: number };

function mainCard(intent: Intent): EnemyCard {
  return {
    ...intent, clash: intent.special || intent.heavy ? 5 : intent.kind === 'guarding' || intent.skill ? 4 : 3,
    damage: Math.round(intent.damage * (intent.heavy ? 0.75 : 0.94)),
    hint: intent.kind === 'guarding' && !intent.skill && !intent.special
      ? '本路减伤 60%，可被穿透。' : intent.hint,
  };
}

// This second lane depends only on the round seed and the opponent. It is already
// committed before the player chooses what to keep or which attacks to intercept.
function flank(c: Combat): EnemyCard {
  const { attack } = enemyStats(c);
  const practice = c.mode === 'tutorial';
  const n = nextSeed(c.seed ^ 0x7c4f81ad) / 0x1_0000_0000;
  const block = practice ? c.round === 3 : n < (c.foe.style === 'weave' ? 0.3 : 0.17);
  const magic = practice ? c.round % 2 === 0 : ((c.seed >>> 9) % 100) < (c.foe.style === 'edge' ? 30 : 55);
  const hard = !practice && n > 0.7;
  const kind = block ? 'guarding' : magic ? 'magic' : 'physical';
  return {
    kind, name: block ? '侧身架盾' : magic ? hard ? '追踪光束' : '流光' : hard ? '追身斩' : '佯攻',
    clash: block || hard ? 4 : 3, heavy: false, healing: 0,
    damage: Math.round(attack * (block ? 0.55 : hard ? 1.02 : 0.78)),
    hint: block ? '本路减伤 60%，可被穿透。' : '',
  };
}

export function cardTable(hero: Hero) {
  const c = hero.combat;
  if (!c?.cards) throw new Error('当前没有手牌战斗。');
  const deck = deckFor(hero);
  const { hand, draw, discard, held } = c.cards;
  const lead = mainCard(intentFor(hero));
  const side = flank(c);
  if (c.mode === 'tutorial' && c.round === 1) {
    // Open a real opportunity to heal or counter, without waiving the skill's condition.
    if (hero.card.style === 'bloom') {
      Object.assign(lead, {
        name: '酸液扑击', damage: 38, clash: 5, heavy: true, hint: '挡住一部分伤害，下轮可以用回春反攻。',
      });
    } else if (hero.card.style === 'weave') {
      Object.assign(side, { name: '侧翼突袭', damage: 14, clash: 4, heavy: true, hint: '用守势拦截，为下轮回护做准备。' });
    }
  }
  const future = { ...c, round: c.round + 1, seed: nextSeed(c.seed) };
  const foreseen = intentFor({ ...hero, combat: future });
  // Special rounds and teaching windows are scripted. Never promise a conditional
  // enemy skill which depends on an action the player has yet to choose.
  const scripted = foreseen.special || ((c.mode === 'tutorial' || c.mode === 'trial') && future.round % 3 === 2);
  const conversions: BattleCard[] = [
    { id: 'convert-basic', name: '普通攻击', kind: 'basic' },
    { id: 'convert-guard', name: '防御', kind: 'guard' },
    signatureCard(hero),
  ];
  if (hasTrial(hero, 10)) conversions.push({ id: 'dawn', name: '破晓', kind: 'dawn', slot: 5 });
  if (lead.special === 'web') conversions.push({ id: 'web', name: '击破蛛网', kind: 'web' });
  if (lead.special === 'song' || lead.special === 'chart' || lead.special === 'theft') {
    conversions.push({ id: 'convert-strong', name: '强攻', kind: 'strong' });
  }
  const items = (Object.keys(ITEMS) as Item[]).filter(id => !c.usedItem && hero.bag[id] > 0)
    .map(id => ({ id, ...ITEMS[id] }));
  return {
    hand: hand.map((i, index) => held && index === 0 ? { ...deck[i], held: true } : deck[i]),
    draw: draw.length, discard: discard.length, conversions, items,
    enemies: [lead, side], next: scripted ? mainCard(foreseen) : flank(future),
  };
}
