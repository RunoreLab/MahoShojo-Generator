import { useState } from 'react';
import {
  Backpack, BookOpen, Flame, Check, CirclePlus, Coins, Crown, Feather, Flag, Gem, History, Layers, LockKeyhole, Shield, Sparkles, Sword, Swords, Trophy,
} from 'lucide-react';
import {
  BOSSES, BRANCHES, BRANCH_HINTS, GEAR, ITEMS, MAX_LEVEL, MODES, PRESETS, STYLES, TRIAL_REWARDS, TRIALS,
  duelEnemyStats as enemyStats, hasTrial, heroStats, milestones, nextMilestone, opponent, cardStats, techniques, trialGoal, winReward, xpNeeded,
  type Blueprint, type DeckAction, type Encounter, type Gear, type Hero, type Item, type Preparation,
} from '@mahoshojo/domain/rpg';
import { Action, CardName, Meter, Title, accent, growthLabel, inset, muted, panel, prose, summary } from './bits';
import { DeckView } from './DeckView';
import { Catalogue, GrowthPreview } from './picker';

const tabs = [
  { id: 'challenge', name: '挑战', icon: Swords },
  { id: 'deck', name: '牌组', icon: Layers },
  { id: 'growth', name: '成长', icon: BookOpen },
  { id: 'bag', name: '行囊', icon: Backpack },
  { id: 'records', name: '战绩', icon: History },
] as const;
export type Tab = typeof tabs[number]['id'];

function PlayerStrip({ hero }: { hero: Hero }) {
  const stats = heroStats(hero);
  const next = nextMilestone(hero);
  return <section aria-label="当前角色" className={panel + ' grid items-center gap-4 sm:grid-cols-2'}>
    <div className="space-y-2">
      <CardName card={hero.card} sub={hero.level + ' 级 · ' + STYLES[hero.card.style].name + ' · ' + growthLabel(hero.card)} />
      <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm tabular-nums">
        <span className="inline-flex items-center gap-1"><Shield aria-hidden="true" className="size-4" />生命 {stats.hp}</span>
        <span className="inline-flex items-center gap-1"><Sword aria-hidden="true" className="size-4" />攻击 {stats.attack}</span>
        <span className="inline-flex items-center gap-1"><Coins aria-hidden="true" className="size-4" />金币 {hero.coins}</span>
      </div>
    </div>
    <div className="space-y-2">
      {hero.level === MAX_LEVEL ? <strong>已达满级</strong> : <Meter value={hero.xp} max={xpNeeded(hero.level)} label="升级经验" highlight />}
      <p className={muted}>{next ? '下一目标 · ' + next.level + ' 级 ' + next.name
        : hasTrial(hero, 30) ? '极限挑战已开放，去刷新最快战绩吧。' : '通过最终试炼，开放首领极限挑战。'}</p>
    </div>
  </section>;
}

type Start = (encounter: Encounter) => void;
function Duel({ hero, library, start, onCustom, selected, onSelect }: {
  hero: Hero; library: Blueprint[]; start: Start; onCustom: () => void;
  selected: Blueprint; onSelect: (card: Blueprint) => void;
}) {
  const [offset, setOffset] = useState(0);
  const target = { mode: 'duel', card: selected, offset } as const;
  const match = opponent(hero, target);
  const stats = enemyStats(match);
  const reward = winReward(hero, match);
  const learned = techniques(selected).filter((s) => s.level <= match.level);
  return <div className="grid items-start gap-4 lg:grid-cols-2">
    <Catalogue title="选择对手" defeated={milestones(hero).presets} library={library} onCustom={onCustom} selected={selected} onSelect={onSelect} />
    <div className={panel + ' space-y-4'}>
      <CardName card={selected} sub={match.level + ' 级 · 生命 ' + stats.hp + ' · 攻击 ' + stats.attack} />
      <p className={prose}>{selected.trait}</p>
      {learned.length > 0 && <details>
        <summary className={summary}>对手招式 · {learned.map((s) => s.name).join('、')}</summary>
        {learned.map((s) => <p key={s.slot} className={prose}>{s.name} · {s.source}</p>)}
      </details>}
      <fieldset className="min-w-0 space-y-2">
        <legend className="mb-1 font-medium">挑战难度</legend>
        <div className="flex flex-wrap gap-2">
          {[-2, -1, 0, 1, 2].filter((n) => hero.level + n >= 1 && hero.level + n <= MAX_LEVEL).map((n) =>
            <Action key={n} icon={n === 0 ? Swords : n < 0 ? Feather : Flame} selected={offset === n} onClick={() => setOffset(n)}>
              {n === 0 ? '同级' : n < 0 ? '低 ' + -n + ' 级' : '高 ' + n + ' 级'}
            </Action>)}
        </div>
      </fieldset>
      <div className={inset}>
        <p className="text-sm font-medium">胜利奖励　{reward.xp} 经验 · {reward.coins} 金币</p>
        <p className={prose + ' mt-1'}>{reward.firstClear && selected.origin === 'preset' ? '含预设首胜的 10 枚额外金币，还可免费选学一招。' : '可自由重战。'}战败不扣金币，每次出发都从满生命开始。</p>
      </div>
      <Action main icon={Swords} className="min-h-12 w-full" onClick={() => start(target)}>
        <span className="[overflow-wrap:anywhere]">挑战{selected.name}</span>
      </Action>
    </div>
  </div>;
}

function Bosses({ hero, start }: { hero: Hero; start: Start }) {
  const [master, setMaster] = useState(false);
  const unlocked = hasTrial(hero, 30);
  return <div className="space-y-4">
    <div className={panel + ' flex flex-wrap items-center justify-between gap-2'}>
      <p className={prose}>首领等级固定。首胜获得额外金币和经验，留意它们独有的招式。</p>
      {unlocked && <Action icon={Crown} selected={master} onClick={() => setMaster(!master)}>极限挑战 · 30 级</Action>}
    </div>
    <div className="grid gap-4 md:grid-cols-2">
      {BOSSES.map((boss) => {
        const target = { mode: master ? 'master' : 'boss', id: boss.id } as const;
        const match = opponent(hero, target);
        const reward = winReward(hero, match);
        return <article key={boss.id} className={panel + ' flex flex-col gap-3'}>
          <div className={'flex flex-wrap items-center justify-between gap-2 text-sm font-semibold ' + accent}>
            <span>{boss.title}</span>
            {!reward.firstClear && <span className="flex items-center gap-1"><Trophy className="size-4" aria-hidden="true" />已战胜</span>}
          </div>
          <CardName card={match.foe} sub={match.level + ' 级 · 生命 ' + enemyStats(match).hp + ' · 攻击 ' + enemyStats(match).attack} />
          <p className={prose + ' grow'}>{boss.hint}</p>
          <p className={muted}>{reward.firstClear ? '首胜' : '重战'} · {reward.xp} 经验 · {reward.coins} 金币</p>
          <Action icon={Swords} onClick={() => start(target)}>{match.level > hero.level ? '越级挑战' : '挑战首领'}</Action>
        </article>;
      })}
    </div>
  </div>;
}

function Trials({ hero, start }: { hero: Hero; start: Start }) {
  const style = STYLES[hero.card.style];
  return <div className={panel + ' space-y-4'}>
    <Title icon={Sparkles}>镜中试炼 · {style.skill}</Title>
    <p className={prose}>{style.hint} 试炼中每次施展招牌技额外恢复 10% 生命。补打时，生命和攻击按试炼等级计算，保留已学技能与强化。</p>
    <div className="grid gap-3 md:grid-cols-3">
      {TRIALS.map((level, i) => {
        const done = hasTrial(hero, level);
        const locked = hero.level < level;
        return <section key={level} className={inset + ' flex flex-col gap-3'}>
          <h3 className="font-semibold">{level} 级 · {['初识', '共鸣', '超越'][i]}</h3>
          <p className={prose + ' grow'}>使出 {trialGoal(level)} 次「{style.skill}」并获胜。</p>
          <p className={'text-sm ' + accent}>{TRIAL_REWARDS[i]}</p>
          <Action icon={done ? Check : locked ? LockKeyhole : Swords} disabled={locked} onClick={() => start({ mode: 'trial', level })}>
            {done ? '已通过 · 再次挑战' : locked ? level + ' 级开放' : '进入试炼'}
          </Action>
        </section>;
      })}
    </div>
  </div>;
}

type Prepare = (action: Preparation) => void;
function Growth({ hero, change }: { hero: Hero; change: Prepare }) {
  const style = STYLES[hero.card.style];
  const hints = [
    BRANCH_HINTS[hero.card.style],
    ['开场额外获得 1 点能量。', '开场获得最大生命 16% 的护盾。'],
    ['每场一次，受到致命伤害时保留 1 生命。', '敌方生命不高于三分之一时，直接伤害提高 28%。'],
  ];
  return <div className="grid items-start gap-4 lg:grid-cols-2">
    <section className={panel + ' space-y-4'}>
      <Title icon={BookOpen}>原卡与招式</Title>
      <p className={prose}>{hero.card.trait} {hero.card.caution}</p>
      <div className={inset + ' space-y-1'}>
        <h3 className="font-semibold">1 级 · {style.skill}</h3>
        <p className={prose}>{style.hint} 招牌技可由任意手牌转化，不占招式位。</p>
      </div>
      <p className={muted}>已装备 {hero.techniques.length} / 2 · 已装备的招式进入牌组，战斗外可自由更换。</p>
      {techniques(hero.card).map((s) => {
        const equipped = hero.techniques.includes(s.slot);
        const info = cardStats(hero, { id: 'preview', name: s.name, kind: s.effect, skill: s });
        const locked = hero.level < s.level;
        const full = !equipped && hero.techniques.length >= 2;
        return <div key={s.slot} className={inset + ' space-y-2'}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">{s.level} 级 · {s.name}</h3>
            <Action size="sm" icon={locked ? LockKeyhole : equipped ? Check : CirclePlus}
              disabled={locked || full} selected={equipped} onClick={() => change({ kind: 'technique', slot: s.slot })}>
              {locked ? '尚未习得' : equipped ? '卸下' : full ? '先卸下一招' : '装备'}
            </Action>
          </div>
          <p className={muted}>攻 {info.attack} · 防 {info.guard} · 交锋 {info.clash} · 耗能 {info.cost} · 耗印 {info.spend} · {info.hint}</p>
          <p className={prose}>「{s.source}」</p>
        </div>;
      })}
      <p className={prose}>{hasTrial(hero, 10) ? '破晓已解锁。生命降至一半可花费 1 能量和 2 枚印记，穿透对手的护盾。' : '通过 10 级专属试炼可额外习得绝境技「破晓」。'}</p>
    </section>
    <section className={panel + ' space-y-5'}>
      <GrowthPreview card={hero.card} />
      <Title icon={Sparkles}>成长分支</Title>
      <p className={prose}>达到指定等级时自动启用第一项。随时免费切换，不用重练角色。</p>
      {BRANCHES.map((branch, index) => (
        <div className="space-y-2" key={branch.name}>
          <h3 className="font-semibold">{branch.level} 级 · {branch.name}{hero.level < branch.level && ' · 未开放'}</h3>
          {(['a', 'b'] as const).map((choice, i) => {
            const picked = hero.level >= branch.level && hero.branches[index] === choice;
            return <Action key={choice} icon={picked ? Check : hero.level < branch.level ? LockKeyhole : Gem}
              selected={picked} disabled={hero.level < branch.level} className="w-full justify-start gap-3 py-3 text-left disabled:opacity-80"
              onClick={() => change({ kind: 'branch', index, choice })}>
              <span><strong>{branch[choice]}</strong><span className={'block font-normal ' + muted}>{hints[index][i]}</span></span>
            </Action>;
          })}
        </div>
      ))}
    </section>
  </div>;
}

function Shop({ hero, change }: { hero: Hero; change: Prepare }) {
  return <div className="grid items-start gap-4 lg:grid-cols-2">
    <section className={panel + ' space-y-4'}>
      <Title icon={Backpack}>消耗品</Title>
      <p className={prose}>每种最多携带 9 件。每场只能使用其中一件，占用一回合。</p>
      {(Object.keys(ITEMS) as Item[]).map((item) => {
        const { price, name, hint } = ITEMS[item];
        const full = hero.bag[item] >= 9;
        return <article className={inset + ' space-y-2'} key={item}>
          <h3 className="font-semibold">{name} · 持有 {hero.bag[item]}</h3>
          <p className={prose}>{hint}</p>
          <Action icon={Coins} disabled={full || price > hero.coins} onClick={() => change({ kind: 'item', item })}>
            {full ? '持有已满' : (price > hero.coins ? '金币不足' : '购买一件') + ' · ' + price + ' 金币'}
          </Action>
        </article>;
      })}
    </section>
    <section className={panel + ' space-y-4'}>
      <Title icon={Gem}>饰品</Title>
      <p className={prose}>只能佩戴一件。首次购买会立即佩戴，之后可以免费更换。</p>
      {(Object.keys(GEAR) as Gear[]).map((gear) => {
        const { price, name, hint } = GEAR[gear];
        const owned = gear === 'none' || hero.owned.includes(gear);
        const active = hero.gear === gear;
        return <article className={inset + ' space-y-2'} key={gear}>
          <h3 className="font-semibold">{name}</h3>
          <p className={prose}>{hint}</p>
          <Action icon={active ? Check : owned ? Gem : Coins} selected={active} disabled={active || !owned && price > hero.coins}
            onClick={() => change({ kind: 'gear', gear })}>
            {active ? '已选用' : owned ? gear === 'none' ? '卸下饰品' : '佩戴' : (price > hero.coins ? '金币不足' : '购买并佩戴') + ' · ' + price + ' 金币'}
          </Action>
        </article>;
      })}
    </section>
  </div>;
}

function Records({ hero }: { hero: Hero }) {
  const progress = milestones(hero);
  return <section className={panel + ' space-y-4'}>
    <Title icon={Trophy}>挑战记录</Title>
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      <Meter label="预设首胜" value={progress.presets.size} max={PRESETS.length} highlight />
      <Meter label="首领" value={progress.bosses} max={BOSSES.length} />
      <Meter label="专属试炼" value={progress.trials} max={TRIALS.length} />
      <Meter label="极限挑战" value={progress.masters} max={BOSSES.length} />
    </div>
    <p className={prose}>{progress.open.length ? '在自由挑战中初次战胜每名预设对手，可额外获得 10 金币。' : '25 场初遇，25 次胜利。你已战胜所有预设对手。'}</p>
    {!hero.records.length && <p className={prose}>还没有完成的挑战。撤退不计入胜负。</p>}
    {hero.records.map((entry) => (
      <div key={entry.mode + entry.foeId} className="flex flex-wrap items-center justify-between gap-2 border-t border-(--app-border-strong) pt-3">
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <strong>{entry.name}</strong>
          <p className={muted}>{MODES[entry.mode]} · {entry.wins} 胜 {entry.losses} 负</p>
        </div>
        {entry.wins > 0 && <p className={muted}>首胜时 {entry.firstLevel} 级 · 最高击败 {entry.highest} 级 · 最快 {entry.fastest} 回合</p>}
      </div>
    ))}
  </section>;
}

export function Home({ hero, library, start, change, changeDeck, tab, setTab, onCustom, opponentCard, onOpponent }: {
  hero: Hero; library: Blueprint[]; start: Start; change: Prepare; changeDeck: (action: DeckAction) => void; tab: Tab; setTab: (tab: Tab) => void;
  onCustom: () => void; opponentCard?: Blueprint; onOpponent: (card: Blueprint) => void;
}) {
  const [mode, setMode] = useState<'duel' | 'boss' | 'trial'>('duel');
  const selected = opponentCard ?? PRESETS.find((c) => c.id !== hero.card.id)!;
  return <div className="space-y-4">
    <PlayerStrip hero={hero} />
    <nav aria-label="历练活动" className="grid grid-cols-3 gap-2 sm:grid-cols-5">
      {tabs.map(({ id, name, icon }) => <Action key={id} icon={icon} className="min-w-0 gap-1 px-1"
        selected={tab === id} onClick={() => setTab(id)}>{name}</Action>)}
    </nav>
    {tab === 'challenge' && <>
      <div className="flex flex-wrap gap-2">
        <Action icon={Swords} selected={mode === 'duel'} onClick={() => setMode('duel')}>自由挑战</Action>
        <Action icon={Crown} selected={mode === 'boss'} onClick={() => setMode('boss')}>首领</Action>
        <Action icon={Sparkles} selected={mode === 'trial'} onClick={() => setMode('trial')}>专属试炼</Action>
        <Action icon={Flag} onClick={() => start({ mode: 'tutorial' })}>初战练习</Action>
      </div>
      {mode === 'duel' && <Duel hero={hero} library={library} start={start} onCustom={onCustom} selected={selected} onSelect={onOpponent} />}
      {mode === 'boss' && <Bosses hero={hero} start={start} />}
      {mode === 'trial' && <Trials hero={hero} start={start} />}
    </>}
    {tab === 'deck' && <DeckView hero={hero} change={changeDeck} />}
    {tab === 'growth' && <Growth hero={hero} change={change} />}
    {tab === 'bag' && <Shop hero={hero} change={change} />}
    {tab === 'records' && <Records hero={hero} />}
  </div>;
}
