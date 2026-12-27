import { describe, expect, it } from 'vitest';
import { rpgBlueprintResponse } from '@mahoshojo/contracts/rpg';
import { designSamples } from './fixtures/rpg-designs';
import {
  actionsFor, activeHero, BOSSES, emptyWorld, enlist, generatedCard, heroStats, intentFor, manualCard, playTurn, PRESETS, startBattle, STYLE_IDS,
  techniques, trialGoal, type Blueprint, type Command, type Encounter, type Hero,
} from '../src/rpg';

// Reproducible command policies, device-local only. None can read a future turn or use gold or items.
type Policy = 'attack' | 'read' | 'compare' | 'trial';

function choose(hero: Hero, policy: Policy) {
  const fight = hero.combat!;
  const options = actionsFor(hero).filter((m) => !m.reason && !m.item);
  const find = (id: string) => options.find((m) => m.id === id);
  const basic = find('basic')!;
  const guard = find('guard')!;
  if (policy === 'attack') return find('strong') ?? basic;
  if (policy === 'read') return find('web') ?? find('signature') ?? (intentFor(hero).heavy ? guard : find('strong') ?? basic);
  if (policy === 'trial' && fight.triggerCount < trialGoal(fight.level)) {
    return find('signature') ?? (['bloom', 'echo'].includes(hero.card.style) ? basic : guard);
  }
  const { attack } = heroStats(hero);
  const score = (m: Command) => {
    if (m.damage >= fight.enemyHp) return 10000;
    if (m.received >= fight.hp + m.healed) return -10000;
    const reserve = m.energyAfter * 0.28 + m.marksAfter * 0.06 + (m.burn && !fight.burn ? 0.44 : 0) + (m.id === 'web' ? 1.5 : 0);
    return m.damage - m.restored + 0.93 * (m.healed - m.received) + attack * reserve;
  };
  return options.sort((a, b) => score(b) - score(a))[0];
}

function play(card: Blueprint, level: number, seed: number, encounter: Encounter, policy: Policy) {
  const slot = activeHero(enlist(emptyWorld(), card, 'hero', Math.imul(seed, 2654435761) >>> 0))!;
  slot.level = level;
  const known = techniques(card).filter((s) => s.level <= level).map((s) => s.slot);
  slot.techniques = encounter.mode === 'master' && seed % 3 === 0 ? known.slice(0, 2) : known.slice(-2);
  if (encounter.mode === 'master') {
    slot.records = [10, 20, 30].map((l) => ({
      mode: 'trial', foeId: 'trial-' + l, name: '镜中倒影 · ' + l, wins: 1, losses: 0, firstLevel: l, fastest: 8, highest: l,
    }));
  }
  if (seed % 2) slot.branches = ['b', 'b', 'b'];
  let h = startBattle(slot, encounter);
  while (h.combat) h = playTurn(h, choose(h, policy).id);
  return h.result!;
}

const representatives = PRESETS.slice(0, 6);
const full = process.env.RPG_BALANCE_FULL === '1';

function sample(encounters: Encounter[], policy: Policy, levels: number[], seeds: number, roster: readonly Blueprint[] = representatives) {
  let total = 0;
  let rounds = 0;
  const wins = roster.map((card) => {
    let won = 0;
    for (const level of levels) for (const e of encounters) for (let i = 1; i <= seeds; i++) {
      const result = play(card, level, i, e, policy);
      total++;
      rounds += result.rounds;
      if (result.outcome === 'win') won++;
    }
    return won;
  });
  const rate = wins.reduce((sum, n) => sum + n, 0) / total;
  if (full) console.info(policy, encounters[0].mode === 'duel' ? encounters[0].offset : encounters[0], { rate, total, rounds: rounds / total, wins });
  return { rate, total, rounds: rounds / total, wins };
}

describe('角色历练可复现平衡样本', () => {
  it('同级有风险，读招有效，难度递增且六种风格均可越级', () => {
    const run = (policy: Policy, offset: number) => sample(
      PRESETS.map((card) => ({ mode: 'duel', offset, card })), policy, [3, 12, 22, 27], full ? 5 : 2,
    );
    const simple = run('attack', 0);
    const normal = run('read', 0);
    const expert = run('compare', 0);
    const hard = run('compare', 2);
    expect(run('read', -2).rate).toBeGreaterThan(normal.rate);
    expect(normal.rate).toBeGreaterThan(simple.rate + 0.15);
    expect(normal.rate).toBeLessThan(0.88);
    expect(expert.rate).toBeGreaterThan(normal.rate);
    expect(expert.rounds).toBeGreaterThan(5);
    expect(expert.rounds).toBeLessThan(11);
    expect(hard.rate).toBeLessThan(expert.rate - 0.1);
    expect(Math.min(...hard.wins)).toBeGreaterThan(0);
  }, 30000);

  it('同一批合成卡分别用兼容方案和阶段配点迎战，教学、同级挑战与试炼均有胜机', () => {
    const duels = (full ? PRESETS : representatives).map(card => ({ mode: 'duel' as const, offset: 0, card }));
    for (const version of ['draft', 'draftV2'] as const) {
      const roster = designSamples.map(({ source, draft }) => {
        const card = generatedCard(source, rpgBlueprintResponse(draft)[version]);
        expect(card.skills).toHaveLength(draft.skills.length);
        expect(card.curve).toEqual(version === 'draftV2' ? draft.curve : undefined);
        return card;
      });
      if (full) console.info('合成卡对照', version);
      const read = sample(duels, 'read', [3, 12, 22, 27], full ? 5 : 2, roster);
      const compare = sample(duels, 'compare', [3, 12, 22, 27], full ? 5 : 2, roster);
      expect(compare.rate).toBeGreaterThan(read.rate);
      expect(Math.min(...compare.wins)).toBeGreaterThan(0);
      expect(sample([{ mode: 'tutorial' }], 'read', [1], full ? 10 : 2, roster).rate).toBe(1);
      for (const level of [10, 20, 30]) {
        const trial = sample([{ mode: 'trial', level }], 'trial', [level], full ? 15 : 3, roster);
        expect(Math.min(...trial.wins), version + ' · ' + level).toBeGreaterThan(0);
      }
    }
  }, 30000);

  it('六种招牌技开局都能取胜，试炼和首领可在开放等级零消耗完成', () => {
    for (const { id, level } of BOSSES) {
      const boss = sample([{ mode: 'boss', id }], 'compare', [level], full ? 56 : 12);
      expect(Math.min(...boss.wins), id).toBeGreaterThan(0);
      expect(boss.rounds).toBeGreaterThan(7);
    }
    expect(sample([{ mode: 'tutorial' }], 'read', [1], 10).rate).toBe(1);
    for (const level of [10, 20, 30]) {
      const trial = sample([{ mode: 'trial', level }], 'trial', [level], full ? 40 : 10);
      expect(Math.min(...trial.wins)).toBeGreaterThan(0);
    }
  }, 30000);

  it('极限首领有风险，六种风格零消耗也有胜机；完整样本覆盖全部预设和苛刻的自定义卡', () => {
    for (const { id } of BOSSES) {
      const master = sample([{ mode: 'master', id }], 'compare', [30], 48, full ? PRESETS : representatives);
      expect(Math.min(...master.wins), id).toBeGreaterThan(0);
      expect(master.rate, id).toBeLessThan(0.9);
    }
    if (!full) return;
    const growth = ['balanced', 'power', 'vitality'] as const;
    const templates = STYLE_IDS.flatMap((style) => growth.map((g) =>
      manualCard({ name: style + '-' + g, text: '训练' }, style, g)));
    const restricted: Blueprint[] = templates.map((card) => ({
      ...card, skills: [{
        name: '逆境疗愈', source: '只有虚弱且对手防守时可以疗伤', stage: 'late',
        effect: 'heal', condition: 'guarding', lowHp: true, spend: 3, exhaust: true,
      }],
    }));
    const custom = [...templates, ...restricted];
    for (const { id, level } of BOSSES) {
      const boss = sample([{ mode: 'boss', id }], 'compare', [level], 32, custom);
      const master = sample([{ mode: 'master', id }], 'compare', [30], 48, custom);
      expect(Math.min(...boss.wins, ...master.wins), id).toBeGreaterThan(0);
    }
    for (const level of [10, 20, 30]) {
      const trial = sample([{ mode: 'trial', level }], 'trial', [level], 24, [...PRESETS, ...custom]);
      expect(Math.min(...trial.wins), String(level)).toBeGreaterThan(0);
    }
  }, 60000);

  it('满级复苏型保留护身分支和饰品时，可以零消耗补低级试炼', () => {
    for (const [card, gear] of [['C01', 'charm'], ['M04', 'needle']] as const) {
      const base = activeHero(enlist(emptyWorld(), PRESETS.find((p) => p.id === card)!, 'bloom', 1))!;
      let hero = startBattle({ ...base, level: 30, gear, owned: [gear], branches: ['a', 'b', 'b'] }, { mode: 'trial', level: 10 });
      expect(hero.combat!.hp).toBe(heroStats(hero).hp);
      while (hero.combat) hero = playTurn(hero, choose(hero, 'trial').id);
      expect(hero.result?.outcome).toBe('win');
      expect(hero.level).toBe(30);
    }
  });

  it('从 1 级至 30 级可全程不用金币、道具或生成服务', () => {
    for (const card of representatives) {
      let hero = activeHero(enlist(emptyWorld(), card, 'hero', 2077))!;
      for (let n = 0; n < 170 && hero.level < 30; n++) {
        hero = startBattle(hero, { mode: 'duel', offset: 0, card: PRESETS[n % PRESETS.length] });
        while (hero.combat) hero = playTurn(hero, choose(hero, 'compare').id);
      }
      expect(hero.level, card.name).toBe(30);
      expect(hero.bag.potion).toBe(1);
      expect(hero.coins).toBeGreaterThan(0);
    }
  }, 30000);
});
