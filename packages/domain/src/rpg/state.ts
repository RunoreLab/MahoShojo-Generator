import { deckStateSchema } from './deck-state';
import { z } from 'zod/v3';
import { RpgDraftSchema } from '@mahoshojo/contracts/rpg';

const int = (max = 1_000_000_000) => z.number().int().min(0).max(max);
const level = int(30).min(1);
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
const name = z.string().trim().min(1).max(60);

export const BlueprintSchema = RpgDraftSchema.extend({
  id, name,
  origin: z.enum(['preset', 'manual', 'ai']),
});
export type Blueprint = z.infer<typeof BlueprintSchema>;

export const gearSchema = z.enum(['none', 'charm', 'needle', 'lamp']);
export type Gear = z.infer<typeof gearSchema>;
const bag = z.object({ potion: int(9), tonic: int(9), bomb: int(9) }).strict();
export type Item = keyof z.infer<typeof bag>;
export const category = z.enum(['tutorial', 'duel', 'boss', 'trial', 'master']);
export type Category = z.infer<typeof category>;
export const intentKind = z.enum(['physical', 'magic', 'guarding']);
export type IntentKind = z.infer<typeof intentKind>;
const branch = z.enum(['a', 'b']);
const seed = int(0xffff_ffff);
const logs = z.array(z.string().max(480)).max(22);

const cardIndex = int(11);
const piles = z.object({
  held: z.literal(true).optional(), // Only the first card can come from the previous hand.
  seed, hand: z.array(cardIndex).length(4), draw: z.array(cardIndex).max(8), discard: z.array(cardIndex).max(8),
}).strict();
export type CardPiles = z.infer<typeof piles>;

const combat = z.object({
  cards: piles.optional(),
  mode: category, foe: BlueprintSchema, level, round: int(18).min(1), seed,
  hp: int(5000).positive(), enemyHp: int(5000).positive(),
  energy: int(3), marks: int(3), guarded: z.boolean(), exhausted: z.boolean(),
  cooldowns: z.array(int(8)).length(6), barrier: int(500), burn: int(4),
  usedItem: z.boolean(), savedOnce: z.boolean(), broken: z.boolean(),
  lastAttack: intentKind.nullable(), previousEnemy: intentKind.nullable(), heavy: z.boolean(),
  triggerCount: int(18), enemyMarks: int(3), enemyExhausted: z.boolean(),
  logs,
}).strict();
export type Combat = z.infer<typeof combat>;

const record = z.object({
  foeId: id, name, mode: category, wins: int(), losses: int(), firstLevel: level,
  fastest: int(18).nullable(), highest: level.nullable(),
}).strict();

const result = z.object({
  mode: category, name, foeId: id, level, rounds: int(18), outcome: z.enum(['win', 'loss', 'retreat']),
  xp: int(2000), coins: int(2000), previousLevel: level, firstClear: z.boolean(),
  summary: z.string().max(360), logs,
}).strict();
export type BattleResult = z.infer<typeof result>;
const hero = z.object({
  deck: deckStateSchema.optional(),
  id, card: BlueprintSchema, level, xp: int(499), coins: int(), seed,
  branches: z.tuple([branch, branch, branch]),
  techniques: z.array(int(4).min(1)).max(2),
  gear: gearSchema, owned: z.array(gearSchema).max(3), bag,
  records: z.array(record).max(128),
  combat: combat.nullable(), result: result.nullable(),
}).strict();
export type Hero = z.infer<typeof hero>;

export const MAX_HEROES = 12;
export const MAX_CARDS = 64;
export const world = z.object({
  format: z.literal('mahoshojo.rpg.v2'), rules: z.literal(2),
  activeId: id.nullable(), heroes: z.array(hero).max(MAX_HEROES),
  library: z.array(BlueprintSchema).max(MAX_CARDS),
}).strict();
export type World = z.infer<typeof world>;

export const emptyWorld = (): World => ({
  format: 'mahoshojo.rpg.v2', rules: 2, activeId: null, heroes: [], library: [],
});

export const xpNeeded = (lv: number) => lv >= 30 ? 0 : lv === 1 ? 100 : lv <= 5 ? 200 : lv <= 15 ? 300 : lv <= 25 ? 400 : 500;
export const activeHero = (data: World) => data.heroes.find((slot) => slot.id === data.activeId);
export const unique = (values: unknown[]) => new Set(values).size === values.length;
