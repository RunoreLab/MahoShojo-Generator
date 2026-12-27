import { RPG_STORAGE_MAX_BYTES, rpgDraftVersion } from '@mahoshojo/contracts/rpg';
import { validDeck } from './deck';
import { BOSSES, PRESETS } from './catalog';
import { hasTrial, heroStats, techniques, TRIALS } from './characters';
import { enemyStats } from './encounters';
import {
  activeHero, MAX_CARDS, MAX_HEROES, unique, world, xpNeeded, type Blueprint, type Category, type Hero, type World,
} from './state';

function validBlueprint(card: Blueprint) {
  if (card.origin !== 'ai' && rpgDraftVersion(card) !== 1) return false;
  if (!unique(card.skills.map((s) => s.name)) || card.skills.some((s) => s.effect === 'reflect' && s.condition === 'guarding')) return false;
  if (card.origin === 'preset') return PRESETS.some((p) => p.id === card.id && p.name === card.name);
  return card.id.startsWith(card.origin + '-') && /^(manual|ai)-[a-f0-9]{64}$/.test(card.id);
}

function validEncounter(mode: Category, id: string, level: number) {
  if (mode === 'tutorial') return id === 'C01' && level === 1;
  if (mode === 'trial') return TRIALS.some((l) => l === level && id === 'trial-' + l);
  if (mode === 'duel') return /^(manual|ai)-[a-f0-9]{64}$/.test(id) || PRESETS.some((c) => c.id === id);
  return BOSSES.some((b) => b.id === id && level === (mode === 'master' ? 30 : b.level));
}

// Replay uses the player's level before settlement, which may differ after a victory.
function accessible(slot: Hero, mode: Category, level: number, playerLevel: number) {
  if (mode === 'duel') return Math.abs(level - playerLevel) <= 2;
  if (mode === 'trial') return level <= playerLevel;
  if (mode === 'master') return playerLevel === 30 && hasTrial(slot, 30);
  return true;
}

function validHero(slot: Hero) {
  const unlocked = techniques(slot.card).filter((s) => s.level <= slot.level);
  if (!validDeck(slot) || !validBlueprint(slot.card) || !unique(slot.techniques) || slot.techniques.some((n) => !unlocked.some((s) => s.slot === n))
    || !unique(slot.owned) || slot.owned.includes('none') || (slot.gear !== 'none' && !slot.owned.includes(slot.gear))
    || (slot.level === 30 ? slot.xp !== 0 : slot.xp >= xpNeeded(slot.level))
    || !unique(slot.records.map((r) => r.mode + ':' + r.foeId))
    || slot.records.some((r) => {
      if (r.firstLevel > slot.level || (r.mode === 'trial' && Number(r.foeId.slice(6)) > r.firstLevel)
        || (r.mode === 'master' && !accessible(slot, r.mode, 30, r.firstLevel))
        || (r.mode === 'duel' && r.highest && r.highest > slot.level + 2)) return true;
      if (r.wins) return !r.highest || !r.fastest || !validEncounter(r.mode, r.foeId, r.highest);
      const stage = r.mode === 'boss' ? BOSSES.find((b) => b.id === r.foeId)?.level
        : r.mode === 'master' ? 30 : r.mode === 'trial' ? Number(r.foeId.slice(6)) : 1;
      return !r.losses || r.fastest !== null || r.highest !== null || !stage || !validEncounter(r.mode, r.foeId, stage);
    })) return false;
  const c = slot.combat;
  const result = slot.result;
  if (result && (c || result.previousLevel > slot.level || result.rounds !== result.logs.length
    || (result.outcome !== 'retreat' && !result.rounds)
    || !validEncounter(result.mode, result.foeId, result.level)
    || !accessible(slot, result.mode, result.level, result.previousLevel))) return false;
  if (!c) return true;
  if (c.cards) {
    const positions = [...c.cards.hand, ...c.cards.draw, ...c.cards.discard];
    if (positions.length !== 12 || !unique(positions) || (c.cards.held && c.round === 1)) return false;
  }
  return validEncounter(c.mode, c.foe.id, c.level) && (c.mode === 'trial' || validBlueprint(c.foe))
    && c.hp <= heroStats(slot).hp && c.enemyHp <= enemyStats(c).hp && c.triggerCount < c.round
    && c.logs.length === c.round - 1 && accessible(slot, c.mode, c.level, slot.level);
}

// Reject oversized/deep structures before Zod constructs a validation issue per element.
function bounded(value: unknown, depth = 0): boolean {
  if (!value || typeof value !== 'object') return true;
  if (depth > 8) return false;
  if (Array.isArray(value)) return value.length <= 128 && value.every((v) => bounded(v, depth + 1));
  const keys = Object.keys(value);
  return keys.length <= 40 && keys.every((key) => bounded((value as Record<string, unknown>)[key], depth + 1));
}
const invalidSave = '历练存档无效或版本不支持，原数据已保留。';

export function parseWorld(text: string): World {
  return readWorldDocument(text).data;
}

export function readWorldDocument(text: string): { data: World; upgraded: boolean } {
  if (text.length > RPG_STORAGE_MAX_BYTES || new TextEncoder().encode(text).length > RPG_STORAGE_MAX_BYTES) {
    throw new Error('历练存档不能超过 4 MiB。');
  }
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new Error(invalidSave); }
  // Bound collection counts before schema traversal, including rejected documents.
  if (!bounded(raw) || !raw || typeof raw !== 'object' || !('heroes' in raw) || !Array.isArray(raw.heroes)
    || raw.heroes.length > MAX_HEROES || !('library' in raw) || !Array.isArray(raw.library)
    || raw.library.length > MAX_CARDS) throw new Error(invalidSave);
  // Validate the old format/rules pair together. A v1 battle has no card piles and
  // finishes with its original resolver, even after the player exports a v2 backup.
  const upgraded = 'format' in raw && raw.format === 'mahoshojo.rpg.v1' && 'rules' in raw && raw.rules === 1;
  if (upgraded && raw.heroes.some(h => h && (h.deck !== undefined || h.combat?.cards !== undefined))) throw new Error(invalidSave);
  const result = world.safeParse(upgraded ? { ...raw, format: 'mahoshojo.rpg.v2', rules: 2 } : raw);
  if (!result.success) throw new Error(invalidSave);
  const data = result.data;
  if (!unique(data.heroes.map((slot) => slot.id)) || !unique(data.library.map((card) => card.id))
    || data.library.some((card) => card.origin === 'preset' || !validBlueprint(card))
    || (data.heroes.length ? !activeHero(data) : data.activeId !== null)) throw new Error(invalidSave);
  if (!data.heroes.every(validHero)) throw new Error(invalidSave);
  return { data, upgraded };
}

/** Keep an existing local record on collision. Never merge a partial combat or change a source card. */
export function importWorld(local: World, incoming: World): World {
  const heroes = incoming.heroes.filter((s) => !local.heroes.some((x) => x.id === s.id));
  const cards = incoming.library.filter((c) => !local.library.some((x) => x.id === c.id));
  if (local.heroes.length + heroes.length > MAX_HEROES || local.library.length + cards.length > MAX_CARDS) {
    throw new Error('合并后超过本机角色或方案容量，请先备份并整理已有内容。');
  }
  return {
    ...local, activeId: local.activeId ?? incoming.activeId,
    heroes: [...local.heroes, ...heroes], library: [...local.library, ...cards],
  };
}
