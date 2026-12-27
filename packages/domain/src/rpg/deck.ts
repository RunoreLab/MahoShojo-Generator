import type { RpgStyle } from '@mahoshojo/contracts/rpg';
import type { BattleCard, CardKind } from './cards';
import { PRESETS, STYLES } from './catalog';
import { techniques } from './characters';
import type { DeckState } from './deck-state';
import type { Hero } from './state';

const styleCards: Record<RpgStyle, [string, CardKind]> = {
  mirror: ['折光', 'reflect'], weave: ['护阵', 'weaken'], edge: ['破甲', 'pierce'],
  ember: ['残火', 'burn'], bloom: ['萌芽', 'heal'], echo: ['集音', 'charge'],
};

const trainingCards: (BattleCard & { level: number })[] = [
  { id: 'intercept', name: '截击', kind: 'intercept', level: 1 },
  { id: 'dispel', name: '断咒', kind: 'dispel', level: 1 },
  { id: 'strong', name: '强攻', kind: 'strong', level: 1 },
  { id: 'pierce', name: '穿刺', kind: 'pierce', level: 1 },
  { id: 'basic', name: '掩护', kind: 'basic', level: 1 },
  { id: 'charge', name: '凝神', kind: 'charge', level: 5 },
  { id: 'weaken', name: '牵制', kind: 'weaken', level: 12 },
  { id: 'drain', name: '汲取', kind: 'drain', level: 18 },
];
const guard: BattleCard = { id: 'guard', name: '守势', kind: 'guard' };
const base = [trainingCards[0], trainingCards[1], guard, guard];
const initialSlots = (): DeckState['slots'] => ['intercept', 'dispel', 'strong', 'pierce', 'basic'];

const lessons = PRESETS.flatMap(foe => techniques(foe).map(s => ({
  foeId: foe.id,
  card: {
    id: 'borrow-' + foe.id + '-' + s.slot, source: foe.name, borrowed: true,
    // A finisher's timing can be learned, not the opponent's once-per-battle power.
    name: s.effect === 'finish' ? s.name + '·起势' : s.name,
    kind: s.effect === 'finish' ? 'strike' : s.effect,
  } satisfies BattleCard,
})));
const byId = new Map(lessons.map(l => [l.card.id, l]));
const training = new Map(trainingCards.map(c => [c.id, c]));

export const LESSON_PRICE = 40;
export type DeckAction =
  | { kind: 'replace'; index: number; id: string }
  | { kind: 'reset' }
  | { kind: 'learn'; id: string; price: number };

function victories(hero: Hero, foeId: string) {
  return hero.records.find(r => r.mode === 'duel' && r.foeId === foeId)?.wins ?? 0;
}

export function learningOffers(hero: Hero, foeId: string) {
  const wins = victories(hero, foeId);
  if (!wins) return [];
  const learned = hero.deck?.learned.filter(l => byId.get(l.id)?.foeId === foeId) ?? [];
  const nextFreeWin = 1 + 2 * learned.filter(l => !l.paid).length;
  const price = wins >= nextFreeWin ? 0 : LESSON_PRICE;
  return lessons.filter(l => l.foeId === foeId && !learned.some(v => v.id === l.card.id))
    .map(l => ({ foeId, card: l.card, price, wins, nextFreeWin }));
}

export function availableLessons(hero: Hero) {
  return PRESETS.flatMap(foe => learningOffers(hero, foe.id));
}

export function learnedCards(hero: Hero, foeId?: string): BattleCard[] {
  return hero.deck?.learned.filter(l => !foeId || byId.get(l.id)?.foeId === foeId).map(l => cardFor(l.id)) ?? [];
}

function cardFor(id: string) {
  const card = training.get(id) ?? byId.get(id)?.card;
  if (!card) throw new Error('未知的战斗牌。');
  return card;
}

export function deckFor(hero: Hero): BattleCard[] {
  const { style } = hero.card;
  const [name, kind] = styleCards[style];
  const core = { id: 'style-' + style, name, kind, source: STYLES[style].name };
  const own = techniques(hero.card);
  const equipped: BattleCard[] = hero.techniques.map(slot => {
    const skill = own.find(s => s.slot === slot);
    if (!skill || skill.level > hero.level) throw new Error('尚未习得此招式。');
    return { id: 'own-' + hero.card.id + '-' + slot, name: skill.name, kind: skill.effect, slot, skill, source: hero.card.name };
  });
  return [
    ...base, core, equipped[0] ?? core, equipped[1] ?? { id: 'opener', name: '乘隙', kind: 'strike' },
    ...(hero.deck?.slots ?? initialSlots()).map(cardFor),
  ];
}

// Seven slots are derived from the hero. Three training slots and two flexible slots are editable.
export const FIRST_EDITABLE = 7;
export const FIRST_FLEX = 10;

function slotReason(hero: Hero, slots: DeckState['slots'], index: number, id: string) {
  const other = slots.filter((_, i) => i !== index);
  const drill = training.get(id);
  if (drill) {
    if (hero.level < drill.level) return drill.level + ' 级解锁';
    if (other.filter(s => s === id).length + base.filter(s => s.id === id).length >= 2) return '已带满 2 张';
  } else {
    if (index < FIRST_FLEX - FIRST_EDITABLE) return '仅可放在自由位';
    if (!byId.has(id) || !hero.deck?.learned.some(l => l.id === id)) return '尚未学会此招';
    if (other.includes(id)) return '同一借招限带 1 张';
  }
}

export function replacementOptions(hero: Hero, index: number) {
  const slots = hero.deck?.slots ?? initialSlots();
  const choices = index >= FIRST_FLEX - FIRST_EDITABLE ? [...learnedCards(hero), ...trainingCards] : trainingCards;
  return choices.filter(c => c.id !== slots[index])
    .map(card => ({ card, reason: slotReason(hero, slots, index, card.id) }));
}

export function validDeck(hero: Hero) {
  const deck = hero.deck;
  if (!deck) return true;
  const learned = new Set<string>();
  const free = new Map<string, number>();
  for (const entry of deck.learned) {
    const lesson = byId.get(entry.id);
    if (!lesson || learned.has(entry.id)) return false;
    const id = lesson.foeId;
    const count = free.get(id) ?? 0;
    if (entry.paid) {
      if (!count) return false;
    } else {
      if (victories(hero, id) < 1 + count * 2) return false;
      free.set(id, count + 1);
    }
    learned.add(entry.id);
  }
  return deck.slots.every((id, i) => !slotReason(hero, deck.slots, i, id));
}

export function prepareDeck(hero: Hero, action: DeckAction): Hero {
  if (hero.combat) throw new Error('请在战斗外调整牌组。');
  const deck: DeckState = hero.deck ?? { slots: initialSlots(), learned: [] };
  if (action.kind === 'learn') {
    const lesson = byId.get(action.id);
    const offer = lesson && learningOffers(hero, lesson.foeId).find(o => o.card.id === action.id);
    if (!offer) throw new Error('尚未击败该预设对手或已学过此招。');
    if (offer.price !== action.price) throw new Error('学习价格已变化，请重新选择。');
    if (hero.coins < offer.price) throw new Error('金币不足。');
    const learned = [...deck.learned, { id: action.id, paid: offer.price > 0 }];
    return { ...hero, coins: hero.coins - offer.price, deck: { ...deck, learned } };
  }
  const slots: DeckState['slots'] = action.kind === 'reset' ? initialSlots() : [...deck.slots];
  if (action.kind === 'replace') {
    if (!Number.isInteger(action.index) || action.index < 0 || action.index >= slots.length) throw new Error('无效的牌位。');
    const reason = slotReason(hero, slots, action.index, action.id);
    if (reason) throw new Error(reason + '。');
    slots[action.index] = action.id;
  }
  return { ...hero, deck: { ...deck, slots } };
}
