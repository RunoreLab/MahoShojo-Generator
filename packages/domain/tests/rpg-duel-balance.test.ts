import { describe, expect, it } from 'vitest';
import {
  activeHero, BOSSES, cardStats, cardTable, emptyWorld, enlist, hasTrial, heroStats, learningOffers, parseWorld,
  playCards, prepareDeck, PRESETS, previewPlan, startDuel, techniques, TRIALS, trialGoal,
  type Blueprint, type CardPlan, type CardPlay, type Encounter, type Hero,
} from '../src/rpg';

type Strategy = 'attack' | 'match' | 'tactic' | 'noKeep';

// A greedy player can only see today's cards and the one public forecast.
// No access to the deck order, the opponent RNG, or the next hand.
function choose(hero: Hero, strategy: Strategy): CardPlan {
  const table = cardTable(hero);
  const c = hero.combat!;
  const { attack, hp } = heroStats(hero);
  const stats = table.hand.map(card => cardStats(hero, card));
  const options: CardPlay[][] = [[], [], []];
  for (const [target, plays] of options.entries()) {
    for (let index = 0; index < 4; index++) plays.push({ index, target });
    if (target === 2 || strategy === 'attack') continue;
    const enemy = table.enemies[target];
    const want: CardPlay['as'][] = ['signature'];
    if (c.mode === 'trial' && hero.card.style === 'weave' && !c.guarded) want.push('guard');
    if (enemy.special) want.push('web', 'guard', 'basic', 'strong');
    if (c.hp * 2 <= hp) want.push('dawn');
    for (const card of table.conversions) {
      const as = want.find(kind => kind === card.kind);
      if (!as || card.slot !== undefined && (c.exhausted || c.cooldowns[card.slot])) continue;
      // Try spending either of the two least useful cards on a conversion.
      for (const index of [0, 1, 2, 3].sort((a, b) => stats[a].attack + stats[a].guard - stats[b].attack - stats[b].guard).slice(0, 2)) {
        plays.push({ index, target, as });
      }
    }
  }
  let best = -Infinity;
  let answer: CardPlan | undefined;
  for (let i = 0; i < 2; i++) for (let j = i + 1; j < 3; j++) {
    for (const a of options[i]) for (const b of options[j]) {
      if (a.index === b.index) continue;
      const plan = { plays: [a, b] };
      const preview = previewPlan(hero, plan);
      if (preview.reason) continue;
      const { damage, received, healed, restored } = preview;
      const signature = a.as === 'signature' || b.as === 'signature';
      const needs = c.mode === 'trial' && c.triggerCount + Number(signature) < trialGoal(c.level);
      let score = damage - restored;
      if (strategy === 'match') score += attack * (preview.lanes.filter(l => l.success).length + Number(signature)) - received * 0.4;
      if (strategy === 'tactic' || strategy === 'noKeep') {
        score += (healed - received) * 0.95;
        if (signature) score += attack * (c.mode === 'trial' ? 3 : 0.15);
        if (needs && hero.card.style === 'weave' && !c.guarded &&
          [a, b].some(p => p.target < 2 && (p.as ?? table.hand[p.index].kind) === 'guard')) score += attack;
        if (a.as === 'web') score += attack * 2;
        if (received >= c.hp + healed) score -= 10000;
      }
      if (damage >= c.enemyHp + restored) score += needs ? -9999 : 9999;
      if (score > best) { best = score; answer = plan; }
    }
  }
  if (!answer) return { plays: [{ index: 0, target: 0, as: 'guard' }, { index: 1, target: 1, as: 'basic' }] };
  if (strategy === 'tactic') {
    const keep = stats.findIndex((s, i) => s.counter === table.next.kind && !answer!.plays.some(p => p.index === i));
    if (keep >= 0) answer.keep = keep;
  }
  return answer;
}

type Setup = (hero: Hero) => Hero;

function simulate(card: Blueprint, seed: number, level: number, enemy: Encounter, strategy: Strategy, setup?: Setup) {
  const h = activeHero(enlist(emptyWorld(), card, 'sim', Math.imul(seed, 2654435761) >>> 0))!;
  h.level = level;
  if (seed % 2) h.branches = ['b', 'b', 'b'];
  h.techniques = techniques(card).filter(t => t.level <= level).slice(-2).map(t => t.slot);
  if (enemy.mode === 'master') h.records = [10, 20, 30].map(l => ({
    mode: 'trial', foeId: 'trial-' + l, name: '试炼', firstLevel: l, wins: 1, losses: 0, fastest: 8, highest: l,
  }));
  let hero = startDuel(setup ? setup(h) : h, enemy);
  let direct = 0;
  let signature = 0;
  while (hero.combat) {
    const plan = choose(hero, strategy);
    if (plan.plays.some(p => p.target === 2)) direct++;
    if (plan.plays.some(p => p.as === 'signature')) signature++;
    hero = playCards(hero, plan);
  }
  return { ...hero.result!, direct, signature };
}

function sample(encounters: Encounter[], levels: number[], seeds: number, strategy: Strategy = 'tactic',
  heroes = PRESETS.slice(0, 6), setup?: Setup) {
  let rounds = 0, total = 0, direct = 0, signature = 0;
  const counts = heroes.map((card, h) => {
    let won = 0;
    for (const level of levels) for (const target of encounters) for (let seed = 1; seed <= seeds; seed++) {
      const key = 1000003 * (h + 1) + 4999 * (level + 1) + 131 * encounters.indexOf(target) + seed;
      const r = simulate(card, key, level, target, strategy, setup);
      rounds += r.rounds;
      total++;
      direct += r.direct;
      signature += r.signature;
      if (r.outcome === 'win') won++;
    }
    return won;
  });
  const rate = counts.reduce((sum, n) => sum + n, 0) / total;
  return { rate, rounds: rounds / total, direct: direct / rounds, signature: signature / total, total, counts };
}


const full = process.env.RPG_BALANCE_FULL === '1';
const representatives = PRESETS.slice(0, 6);
const report = (title: string, result: ReturnType<typeof sample>) => {
  if (full) console.info(title, JSON.stringify(result));
  return result;
};

describe('牌组实战对照 · 不消耗金币和道具', () => {
  it('读招优于只追求伤害，同级可胜，难度随等级差增加', () => {
    const run = (offset: number, strategy: Strategy) => report(strategy + ' ' + offset, sample(
      (full ? PRESETS : representatives).map(card => ({ mode: 'duel', card, offset })),
      [3, 12, 22, 27], full ? 5 : 1, strategy,
    ));
    const rush = run(0, 'attack');
    const normal = run(0, 'match');
    const tactic = run(0, 'tactic');
    const hard = run(2, 'tactic');
    if (full) {
      expect(tactic.rate).toBeGreaterThan(run(0, 'noKeep').rate);
      expect(hard.rate).toBeGreaterThan(run(2, 'noKeep').rate);
    }
    expect(normal.rate).toBeGreaterThan(rush.rate + 0.15);
    expect(tactic.rate).toBeGreaterThan(0.6);
    expect(tactic.rate).toBeLessThan(1);
    expect(run(-2, 'tactic').rate).toBeGreaterThan(tactic.rate);
    expect(hard.rate).toBeLessThan(tactic.rate - 0.15);
    expect(Math.min(...hard.counts)).toBeGreaterThan(0);
    expect(tactic.rounds).toBeGreaterThan(5);
    expect(tactic.rounds).toBeLessThan(9);
    expect(tactic.direct).toBeGreaterThan(0.05);
    expect(tactic.direct).toBeLessThan(0.7);
  }, 90000);

  it('同一借招换掉不同底牌，仍能保留角色的招牌打法', () => {
    const binding = (index: number): Setup => hero => {
      const teacher = PRESETS.find(p => p.id === 'M01')!;
      const won: Hero = { ...hero, records: [{
        mode: 'duel', foeId: teacher.id, name: teacher.name, firstLevel: 1, wins: 1, losses: 0, highest: 1, fastest: 5,
      }] };
      const id = 'borrow-M01-1';
      const learned = prepareDeck(won, { kind: 'learn', id, price: 0 });
      return prepareDeck(learned, { kind: 'replace', index, id });
    };
    const run = (name: string, setup?: Setup) => report(name, sample(
      (full ? PRESETS : representatives).map(card => ({ mode: 'duel', card, offset: 1 })),
      [3, 12, 22, 27], full ? 3 : 1, 'tactic', representatives, setup,
    ));
    const base = run('穿刺与掩护');
    for (const pair of [run('丝线束缚与掩护', binding(3)), run('穿刺与丝线束缚', binding(4))]) {
      expect(Math.abs(pair.rate - base.rate)).toBeLessThan(0.15);
      expect(pair.signature).toBeGreaterThan(base.signature * 0.75);
      expect(Math.min(...pair.counts)).toBeGreaterThan(0);
    }
  }, 60000);

  it('每种流派都有过关路径，普通和极限首领有风险', () => {
    const roster = full ? PRESETS : representatives;
    const practice = report('教学', sample([{ mode: 'tutorial' }], [1], full ? 10 : 2, 'tactic', roster));
    expect(practice.rate).toBe(1);
    for (const level of [10, 20, 30]) {
      const trial = report('试炼' + level, sample([{ mode: 'trial', level }], [level], full ? 30 : 6, 'tactic', roster));
      expect(Math.min(...trial.counts)).toBeGreaterThan(0);
    }
    for (const { id, level } of BOSSES) {
      const boss = report('首领' + id, sample([{ mode: 'boss', id }], [level], full ? 40 : 10, 'tactic', roster));
      expect(Math.min(...boss.counts), id).toBeGreaterThan(0);
      if (full) {
        const master = report('极限' + id, sample([{ mode: 'master', id }], [30], 40, 'tactic', roster));
        expect(Math.min(...master.counts), id).toBeGreaterThan(0);
        expect(master.rate).toBeLessThan(0.95);
      }
    }
  }, 180000);

  it('整档从初战到满级，不使用金币或道具也能学招、通过全部试炼并开启极限', () => {
    const totals: number[] = [];
    const progress = full ? PRESETS : [PRESETS[0]];
    for (const card of progress) {
      let hero = activeHero(enlist(emptyWorld(), card, 'journey', 2077))!;
      let battles = 0;
      const fight = (target: Encounter) => {
        hero = startDuel(hero, target);
        while (hero.combat) hero = playCards(hero, choose(hero, 'tactic'));
        battles++;
        if (hero.result?.outcome === 'win' && target.mode === 'duel') {
          const free = learningOffers(hero, target.card.id).find(o => o.price === 0);
          if (free) {
            hero = prepareDeck(hero, { kind: 'learn', id: free.card.id, price: 0 });
            if (hero.deck!.learned.length <= 2) {
              hero = prepareDeck(hero, { kind: 'replace', index: 2 + hero.deck!.learned.length, id: free.card.id });
            }
          }
        }
        hero = parseWorld(JSON.stringify({ ...emptyWorld(), heroes: [hero], activeId: hero.id })).heroes[0];
      };
      fight({ mode: 'tutorial' });
      for (let n = 0; n < 170 && hero.level < 30; n++) {
        const trial = TRIALS.find(l => hero.level >= l && !hasTrial(hero, l));
        if (trial) fight({ mode: 'trial', level: trial });
        else fight({ mode: 'duel', offset: 0, card: PRESETS[n % PRESETS.length] });
      }
      expect(hero.level, card.name).toBe(30);
      for (let n = 0; n < 15 && !hasTrial(hero, 30); n++) fight({ mode: 'trial', level: 30 });
      expect(TRIALS.every(level => hasTrial(hero, level)), card.name).toBe(true);
      expect(startDuel(hero, { mode: 'master', id: 'M13' }).combat?.level).toBe(30);
      expect(hero.deck?.learned.every(l => !l.paid)).toBe(true);
      expect(hero.coins).toBeGreaterThan(0);
      expect(hero.bag).toEqual({ potion: 1, tonic: 0, bomb: 0 });
      totals.push(battles);
    }
    if (full) console.info('满级含试炼', totals.length, totals.reduce((sum, n) => sum + n, 0), Math.min(...totals), Math.max(...totals));
  }, 60000);
});
