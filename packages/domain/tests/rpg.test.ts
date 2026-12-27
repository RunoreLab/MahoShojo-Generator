import { describe, expect, it } from 'vitest';
import {
  actionsFor, activeHero, BOSSES, emptyWorld, enlist, generatedCard, getPreset, heroStats, importWorld, intentFor,
  manualCard, milestones, opponent, parseWorld, playTurn, prepare, PRESETS, remember, reviewCard, sourceId, startBattle,
  STYLE_IDS, techniqueInfo, techniques, updateHero, winReward, type Combat, type Hero, type World,
} from '../src/rpg';
import { gain } from '../src/rpg/characters';

function create(id = 'M03', level = 1): Hero {
  const hero = activeHero(enlist(emptyWorld(), getPreset(id), 'test', 1234))!;
  return { ...hero, level, techniques: techniques(hero.card).filter((s) => s.level <= level).slice(0, 2).map((s) => s.slot) };
}
const worldOf = (hero: Hero): World => ({ ...emptyWorld(), activeId: hero.id, heroes: [hero] });
const load = (hero: Hero) => activeHero(parseWorld(JSON.stringify(worldOf(hero))))!;
const patch = (hero: Hero, change: Partial<Combat>): Hero => ({ ...hero, combat: { ...hero.combat!, ...change } });
const action = (hero: Hero, id: string) => actionsFor(hero).find((a) => a.id === id)!;
describe('资料、内容与预算', () => {
  it('全部预设都能独立建档并重开', () => {
    for (const card of PRESETS) expect(load(create(card.id))).toEqual(create(card.id));
  });
  it('只投影明确字段，拒绝情景，截断时保护字符边界', () => {
    const card = { codename: '  雪  ', magicConstruct: { description: '冻结', token: '密钥' },
      userAnswers: ['问卷'], signature: '原始签名', current_state: { summary: '历史' }, apiKey: 'SECRET' };
    expect(reviewCard(card).source).toEqual({ name: '雪', text: '描述 · 冻结' });
    const scenario = Object.freeze({ templateId: '通用情景', name: '城', content: '夜' });
    expect(() => reviewCard(scenario)).toThrow(/角色卡/);
    const long = reviewCard({ name: '云', content: 'a'.repeat(5999) + '🌌' });
    expect(long.truncated).toBe(true);
    expect(long.source.text).toHaveLength(5999);
  });
  it('复用同一份输入，拒绝越权数值、伪造出处和不可满足的条件', () => {
    const source = { name: '灰', text: '火焰爆发' };
    const skill = { ...getPreset('M03').skills[0], source: '火焰', name: '焰镜' };
    const draft = { style: 'mirror', growth: 'power', trait: '逆流', caution: '', skills: [skill] };
    const ai = generatedCard(source, draft);
    expect(ai.id).toBe(sourceId({ name: ' 灰', text: '火焰爆发 ' }, { version: 1 }));
    expect(sourceId({ ...source, text: '火焰' }, { version: 1 })).not.toBe(ai.id);
    const next = generatedCard(source, { ...draft, curve: { start: -4, mid: 0, end: 5 } });
    expect(next.id).toBe(sourceId(source));
    expect(next.id).not.toBe(ai.id);
    expect(remember(remember(emptyWorld(), ai), next).library).toEqual([next, ai]);
    expect(manualCard(source, ai.style, ai.growth).id).not.toBe(ai.id);
    expect(remember(remember(emptyWorld(), ai), ai).library).toEqual([ai]);
    expect(() => generatedCard(source, { ...draft, damage: 999 })).toThrow();
    expect(() => generatedCard(source, { ...draft, skills: [{ ...skill, source: '虚构' }] })).toThrow(/无效/);
    expect(() => generatedCard(source, { ...draft, skills: [{ ...skill, condition: 'guarding' }] })).toThrow(/无效/);
    const clean = generatedCard(source, { ...draft, skills: [skill, skill] });
    expect(clean.skills).toHaveLength(1);
    expect(clean.caution).toContain('略去');
    expect(techniques(generatedCard(source, { ...draft, skills: [{ ...skill, stage: 'early', effect: 'finish' }] }))[0].level).toBe(20);
    expect(techniques(generatedCard(source, { ...draft, skills: [] }))).toHaveLength(3);
  });
  it('非战斗角色也有本地训练路线，玩家与对手共用同一等级预算', () => {
    const card = manualCard({ name: '散步者', text: '只爱散步' }, 'mirror', 'balanced');
    const hero = activeHero(enlist(emptyWorld(), card, 'h', 41))!;
    expect(heroStats(hero)).toEqual(heroStats(create()));
    expect(opponent(hero, { mode: 'duel', card, offset: -2 }).level).toBe(1);
    expect(opponent({ ...hero, level: 30 }, { mode: 'duel', card, offset: 2 }).level).toBe(30);
    expect(() => opponent(hero, { mode: 'duel', card, offset: 9 })).toThrow();
  });
});

describe('回合制结算', () => {
  it.each(STYLE_IDS)('%s 的首战一定能使出招牌技', (style) => {
    const hero = create(PRESETS.find((c) => c.style === style)!.id);
    let h = startBattle(hero, { mode: 'tutorial' });
    expect(intentFor(h).kind).toBe('physical');
    for (let i = 0; i < 6 && action(h, 'signature').reason; i++) {
      h = playTurn(h, style === 'weave' ? 'guard' : 'basic');
    }
    expect(action(h, 'signature').reason).toBeFalsy();
    const next = playTurn(h, 'signature');
    expect(next.combat?.triggerCount).toBe(1);
    expect(action(next, 'signature').reason).toContain('冷却');
    expect(() => playTurn(next, 'signature')).toThrow(/冷却/);
  });
  it('存档重开和相同输入不改变意图、伤害、能量与奖励', () => {
    let a = startBattle(create(), { mode: 'tutorial' });
    let b = load(a);
    while (a.combat) {
      const snapshot = JSON.stringify(a);
      const move = actionsFor(a).find((m) => !m.reason && m.id === 'strong') ?? action(a, 'basic');
      const next = playTurn(a, move.id);
      expect(snapshot).toBe(JSON.stringify(a));
      expect(intentFor(a)).toEqual(intentFor(b));
      expect(next).toEqual(playTurn(b, move.id));
      if (next.combat) {
        expect(next.combat.hp).toBe(a.combat.hp + move.healed - move.received);
        expect(next.combat.enemyHp).toBe(a.combat.enemyHp - move.damage + move.restored);
        expect(next.combat.energy).toBe(move.energyAfter);
      }
      a = next;
      b = load(next);
    }
    expect(b.level).toBe(2);
    expect(b.result).toMatchObject({ outcome: 'win', xp: 100, coins: 20, firstClear: true });
    expect(b.records[0].wins).toBe(1);
    expect(() => playTurn(b, 'basic')).toThrow(/已结束/);
    expect(winReward(b, opponent(b, { mode: 'tutorial' }))).toMatchObject({ xp: 0, coins: 0 });
  });
  it('对手遵守技能等级、印记与上回合触发条件，封锁期不能反复释放', () => {
    const foe = getPreset('M03');
    const start = startBattle(create('M03', 8), { mode: 'duel', card: foe, offset: 0 });
    const base = patch(start, { round: 3, lastAttack: 'physical', enemyMarks: 0 });
    expect(intentFor(base).skill).toBeUndefined();
    expect(intentFor(patch(base, { lastAttack: 'magic' })).skill?.name).toBe('魔力折射');
    expect(intentFor(patch(base, { enemyMarks: 1 })).skill?.name).toBe('空间转送');
    expect(intentFor(patch(base, { enemyMarks: 1, enemyExhausted: true })).skill).toBeUndefined();
    expect(intentFor(patch(base, { enemyMarks: 1, level: 7 })).skill).toBeUndefined();
  });
  it('普通鹅有自己的攻击名，反射招式说明计入条件奖励', () => {
    const fight = startBattle(create(), { mode: 'duel', card: getPreset('M90'), offset: 0 });
    expect(intentFor(fight).name).toMatch(/缩颈|长鸣|嘎嘎|啄/);
    expect(techniqueInfo(getPreset('M03').skills[0]).description).toContain('额外威力 16%');
  });
  it('失败有保底，撤退没有收益，回合上限不会无限循环', () => {
    const battle = startBattle(create('M05', 5), { mode: 'boss', id: 'C02' });
    const exhausted = patch(battle, { round: 18, exhausted: true, energy: 0 });
    expect(action(exhausted, 'basic').reason).toBeFalsy();
    expect(action(exhausted, 'guard').reason).toBeFalsy();
    expect(playTurn(exhausted, 'guard').result).toMatchObject({ outcome: 'loss', rounds: 18, xp: 15 });
    expect(playTurn(exhausted, 'retreat').result).toMatchObject({ outcome: 'retreat', xp: 0, coins: 0 });
    expect(() => startBattle(battle, { mode: 'tutorial' })).toThrow();
    expect(() => prepare(battle, { kind: 'item', item: 'potion' })).toThrow();
    expect(() => playTurn(battle, 'strong')).toThrow(/能量/);
  });

  it('不把喝药算作近攻，不夸大灼烧尾刀，战斗中只能使用一件道具', () => {
    const h = startBattle(create('M06'), { mode: 'tutorial' });
    const next = playTurn({ ...h, bag: { ...h.bag, potion: 2 } }, 'potion');
    expect(next.combat?.lastAttack).toBeNull();
    expect(next.bag.potion).toBe(1);
    expect(() => playTurn(next, 'potion')).toThrow(/使用过/);
    expect(playTurn(next, 'retreat').bag.potion).toBe(1);
    const hit = action(patch(h, { enemyHp: 4 }), 'signature');
    expect(hit.damage).toBe(4);
    expect(hit.notes.join()).not.toContain('灼烧');
  });
  it.each([
    ['C02', 2, 'guard'], ['C03', 2, 'strong'], ['C05', 1, 'web'],
    ['C06', 2, 'strong'], ['C07', 3, 'basic'], ['M13', 2, 'guard'], ['M13', 3, 'strong'],
  ] as const)('%s 在特定回合可被反制', (id, round, key) => {
    const level = BOSSES.find((b) => b.id === id)!.level;
    const h = patch(startBattle(create('M03', level), { mode: 'boss', id }), { round, energy: 2 });
    expect(h.combat?.level).toBe(level);
    expect(action(h, key).received).toBe(0);
    expect(action(h, key === 'basic' ? 'strong' : 'basic').received).toBeGreaterThan(0);
    const next = playTurn(h, key);
    if (key === 'web') expect(next.combat?.broken).toBeTruthy();
    if (id === 'C03') expect(playTurn(h, 'basic').combat?.exhausted).toBeTruthy();
    if (id === 'C06') expect(action(h, 'basic').energyAfter).toBe(0);
  });
  it('专属试炼要求真实使出招牌技，极限挑战在满级试炼后开放', () => {
    expect(() => startBattle(create(), { mode: 'trial', level: 10 })).toThrow();
    expect(() => startBattle(create('M03', 30), { mode: 'master', id: 'C02' })).toThrow();
    const h = startBattle(create('M06', 30), { mode: 'trial', level: 30 });
    const last = patch(h, { enemyHp: 1, triggerCount: 1, round: 6 });
    expect(playTurn(last, 'basic').result?.outcome).toBe('loss');
    const cleared = playTurn(last, 'signature');
    expect(cleared.result?.outcome).toBe('win');
    expect(startBattle(cleared, { mode: 'master', id: 'C02' }).combat?.level).toBe(30);
  });
});

describe('培养、经济与存档', () => {
  it('逐级扣除经验并保留溢出，技能自动装配，满级不再累积', () => {
    const hero = gain(create('M05'), 970, 0);
    expect(hero).toMatchObject({ level: 6, xp: 70, techniques: [1] });
    expect(prepare(hero, { kind: 'branch', index: 0, choice: 'b' }).branches[0]).toBe('b');
    expect(() => prepare(hero, { kind: 'branch', index: 1, choice: 'a' })).toThrow(/尚未/);
    expect(() => prepare(hero, { kind: 'technique', slot: 3 })).toThrow(/尚未/);
    const max = gain(hero, 20000, 0);
    expect(max).toMatchObject({ level: 30, xp: 0, techniques: [1, 2] });
    expect(() => prepare(max, { kind: 'technique', slot: 3 })).toThrow(/卸下/);
    const change = prepare(prepare(max, { kind: 'technique', slot: 2 }), { kind: 'technique', slot: 3 });
    expect(load(change).techniques).toEqual([1, 3]);
  });
  it('首次击败每个预设有奖励，更换对手和重开也不能重复领取', () => {
    const target = { mode: 'duel', card: getPreset('M06'), offset: 0 } as const;
    const h = startBattle(create('M06', 3), target);
    expect(winReward(h, h.combat!)).toMatchObject({ firstClear: true, coins: 30 });
    const won = load(playTurn(patch(h, { enemyHp: 1 }), 'signature'));
    const progress = milestones(won);
    expect(progress.presets.size).toBe(1);
    expect(progress.open).toHaveLength(24);
    expect(progress.open.some((c) => c.id === 'M06')).toBe(false);
    expect(won.result?.logs[0]).toContain('火星');
    expect(winReward(won, opponent(won, target))).toMatchObject({ firstClear: false, coins: 20 });
    const records: Hero['records'] = Array.from({ length: 127 }, (_, i) => ({
      ...won.records[0], foeId: 'ai-' + String(i).padStart(64, '0'),
    }));
    const full = load({ ...won, records: [...records, ...won.records] });
    const newFight = startBattle(full, { ...target, card: getPreset('C05') });
    const next = load(playTurn(patch(newFight, { enemyHp: 1 }), 'basic'));
    expect(next.records).toHaveLength(128);
    expect(milestones(next).presets.size).toBe(2);
  });

  it('道具和饰品扣款有界，重复佩戴免费并保留相应代价', () => {
    expect(() => prepare(create(), { kind: 'item', item: 'bomb' })).toThrow(/金币/);
    let h = gain(create(), 0, 180);
    h = prepare(h, { kind: 'gear', gear: 'needle' });
    expect(h.coins).toBe(0);
    expect(heroStats(h).hp).toBeLessThan(heroStats(create()).hp);
    const off = prepare(h, { kind: 'gear', gear: 'none' });
    expect(prepare(off, { kind: 'gear', gear: 'needle' })).toEqual(h);
    const rich = gain(create(), 0, 1000);
    expect(prepare(rich, { kind: 'item', item: 'potion' })).toMatchObject({ coins: 970, bag: { potion: 2 } });
    expect(() => prepare({ ...rich, bag: { ...rich.bag, tonic: 9 } }, { kind: 'item', item: 'tonic' })).toThrow(/最多/);
  });
  it('按结算前等级检查重战，拒绝无法进入的试炼和极限挑战进度', () => {
    const fight = startBattle(create('M06', 3), { mode: 'duel', card: getPreset('C01'), offset: -2 });
    const won = load(playTurn(patch({ ...fight, xp: 299 }, { enemyHp: 1 }), 'basic'));
    expect(won.level).toBe(4);
    expect(won.result?.previousLevel).toBe(3);
    expect(() => load({ ...won, result: { ...won.result!, level: 6 } })).toThrow();
    expect(() => load({ ...won, result: { ...won.result!, logs: [] } })).toThrow();
    const trial = startBattle(create('M06', 30), { mode: 'trial', level: 30 });
    expect(() => load({ ...trial, level: 29 })).toThrow();
    const boss = startBattle(create('M06', 30), { mode: 'boss', id: 'M13' });
    expect(() => load(patch(boss, { mode: 'master' }))).toThrow();
    expect(load(playTurn(trial, 'retreat')).result?.rounds).toBe(0);
    const cleared = load(playTurn(patch(trial, {
      round: 5, logs: ['1', '2', '3', '4'], triggerCount: 1, enemyHp: 1,
    }), 'signature'));
    expect(load(startBattle(cleared, { mode: 'master', id: 'M13' })).combat?.mode).toBe('master');
  });

  it('旧档在内存升级并能按原规则结束战斗，拒绝伪装成旧格式的新版字段', () => {
    const before = playTurn(startBattle(create(), { mode: 'tutorial' }), 'basic');
    const legacy = { ...worldOf(before), format: 'mahoshojo.rpg.v1', rules: 1 };
    const upgraded = parseWorld(JSON.stringify(legacy));
    expect(upgraded).toEqual(worldOf(before));
    expect(playTurn(upgraded.heroes[0], 'signature')).toEqual(playTurn(before, 'signature'));
    expect(() => parseWorld(JSON.stringify({ ...legacy, rules: 2 }))).toThrow();
    expect(() => parseWorld(JSON.stringify({ ...upgraded, rules: 1 }))).toThrow();
    expect(() => parseWorld(JSON.stringify({ ...legacy, heroes: [{ ...before, deck: {} }] }))).toThrow();
    expect(() => parseWorld(JSON.stringify({ ...legacy,
      heroes: [{ ...before, combat: { ...before.combat, cards: {} } }],
    }))).toThrow();
  });

  it('拒绝未知版本、异常槽位、非法记录与部分对局，合并保留本地角色', () => {
    const hero = create();
    const local = worldOf(hero);
    expect(() => parseWorld(JSON.stringify({ ...local, rules: 99 }))).toThrow();
    expect(() => load({ ...hero, techniques: [4] })).toThrow();
    expect(() => load({ ...hero, records: [{ foeId: 'C02', mode: 'boss', name: '狼', wins: 0, losses: 1,
      firstLevel: 1, fastest: 0, highest: null }] })).toThrow();
    expect(() => load(patch(startBattle(hero, { mode: 'tutorial' }), { hp: 999 }))).toThrow();
    expect(() => load({ ...hero, xp: 101 })).toThrow();
    expect(() => parseWorld('界'.repeat(1_400_000))).toThrow(/4 MiB/);
    const incoming = updateHero(local, { ...hero, level: 4 });
    expect(importWorld(local, incoming)).toEqual(local);
    expect(importWorld(emptyWorld(), incoming)).toEqual(incoming);
    expect(() => parseWorld(JSON.stringify({ ...local, heroes: [hero, hero] }))).toThrow();
  });
});
