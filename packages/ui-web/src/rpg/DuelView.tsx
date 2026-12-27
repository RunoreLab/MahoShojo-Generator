import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowLeftRight, Backpack, Bookmark, Check, Hand, History, RotateCcw, Shield, Sparkles, Sword, Swords, Undo2, X } from 'lucide-react';
import {
  ATTACKS, cardBonuses, cardStats, cardTable, previewPlan, ROUND_LIMIT, STYLES,
  type BattleCard, type CardPlan, type CardPlay, type CardPreview, type Hero,
} from '@mahoshojo/domain/rpg';
import { Action, accent, inset, muted, panel, prose, summary } from './bits';
import { costLabel, HandCard } from './DuelCard';
import { DuelReference, NextMove, Piles, RoundHeader, TargetCard, Warning } from './DuelBoard';

type DuelProps = { hero: Hero; act: (plan: CardPlan | 'retreat') => void };
type Table = ReturnType<typeof cardTable>;
type Picked = Omit<CardPlay, 'target'>;

function asCard(table: Table, pick: Picked): BattleCard {
  return table.conversions.find(card => card.kind === pick.as) ?? table.hand[pick.index];
}

// Moving an assigned card onto another one swaps the pair. A new hand card
// replaces only the named target, and never silently displaces a third lane.
function assign(plan: CardPlan, pick: Picked, target: number): CardPlan | null {
  const from = plan.plays.find(p => p.index === pick.index);
  const plays: CardPlay[] = [];
  for (const play of plan.plays) {
    if (play.index === pick.index) continue;
    if (play.target !== target) plays.push(play);
    else if (from) plays.push({ ...play, target: from.target });
  }
  if (plays.length === 2) return null;
  plays.push({ ...pick, target });
  return plan.keep === undefined || plan.keep === pick.index ? { plays } : { plays, keep: plan.keep };
}

function Outcome({ hero, forecast, partial }: { hero: Hero; forecast: CardPreview; partial?: boolean }) {
  const c = hero.combat!;
  const { damage, received, healed, restored, energyAfter, marksAfter, notes } = forecast;
  const danger = received >= c.hp + healed;
  return <div className="min-w-0 space-y-1">
    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 tabular-nums">
      <strong>伤害 {damage}</strong><strong className={danger ? accent : ''}>承伤 {received}</strong>
      {healed > 0 && <span>恢复 {healed}</span>}{restored > 0 && <span>敌方恢复 {restored}</span>}
      {danger && <Warning text={partial ? '按当前安排会倒下，还可以再出一张' : '本轮会倒下'} />}
    </div>
    <div className="flex flex-wrap gap-x-3 text-sm tabular-nums text-(--app-text-muted)">
      <span>我方剩 {c.hp + healed - received}</span><span>敌方剩 {c.enemyHp + restored - damage}</span>
      <span>能量 {energyAfter}</span><span>印记 {marksAfter}</span>
    </div>
    {notes.length > 0 && <p className={prose}>{notes.join(' · ')}</p>}
  </div>;
}

function Supplies({ hero, items, act }: DuelProps & { items: Table['items'] }) {
  const [item, setItem] = useState<CardPlan['item']>();
  const plan = { plays: [], item };
  const forecast = item && previewPlan(hero, plan);
  const selected = items.find(c => c.id === item);
  if (hero.combat!.usedItem) return <p className={muted}>本场已使用道具。</p>;
  if (!items.length) return null;
  return <details className={inset}>
    <summary className={summary + ' py-0'}>使用道具 · 每场限一件，占用一回合</summary>
    <div className="mt-3 flex flex-wrap gap-2">
      {items.map(c => <Action icon={Backpack} key={c.id} selected={item === c.id} onClick={() => setItem(item === c.id ? undefined : c.id)}>
        {c.name} × {hero.bag[c.id]}
      </Action>)}
    </div>
    {selected && forecast && <div className="mt-3 space-y-2">
      <p className={prose}>{selected.hint} 本轮不出牌，也不留牌。</p>
      <Outcome hero={hero} forecast={forecast} />
      {forecast.reason && <Warning text={forecast.reason} />}
      <Action icon={Check} main disabled={!!forecast.reason} onClick={() => act(plan)}>确认使用{selected.name}</Action>
    </div>}
  </details>;
}

function Selection({ hero, table, pick, plan, choose, cancel, update }: {
  hero: Hero; table: Table; pick: Picked; plan: CardPlan; choose: (pick: Picked) => void;
  cancel: () => void; update: (plan: CardPlan) => void;
}) {
  const card = asCard(table, pick);
  const stats = cardStats(hero, card);
  const { index } = pick;
  const assigned = plan.plays.some(p => p.index === index);
  return <div className="space-y-2 border-l-4 border-(--app-accent-strong) bg-(--app-surface-80) pl-3">
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm">
      <strong className={accent}>第 {index + 1} 张 · {card.name}</strong>
      <span>攻 {stats.attack} · 防 {stats.guard} · 交锋 {stats.clash}{stats.counter && '，对' + ATTACKS[stats.counter] + ' +2'}</span>
      <span>{costLabel(stats)}</span>
    </div>
    <p className={prose}>{stats.hint} {card.borrowed && card.source && '借招 · ' + card.source}
      {card.held && stats.counter && ' · 上轮留牌，对位' + ATTACKS[stats.counter] + '时防护 +' + cardBonuses(hero).heldGuard}
    </p>
    <div className="flex flex-wrap gap-2">
      {pick.as && <Action icon={Undo2} size="sm" onClick={() => choose({ index })}>还原手牌</Action>}
      {table.conversions.map(c => {
        const as = c.kind;
        if (as !== 'basic' && as !== 'guard' && as !== 'signature' && as !== 'dawn' && as !== 'web' && as !== 'strong') return null;
        const Icon = as === 'basic' || as === 'strong' ? Sword : as === 'guard' ? Shield : Sparkles;
        return <Action key={as} size="sm" icon={Icon} selected={pick.as === as}
          onClick={() => choose(pick.as === as ? { index } : { index, as })}>转为{c.name}</Action>;
      })}
      {assigned ? <Action icon={X} size="sm" onClick={() => update({ ...plan, plays: plan.plays.filter(p => p.index !== index) })}>撤下此牌</Action> :
        <Action icon={Bookmark} size="sm" selected={plan.keep === index} disabled={hero.combat!.round === ROUND_LIMIT}
          onClick={() => update(plan.keep === index ? { plays: plan.plays } : { ...plan, keep: index })}>
          {plan.keep === index ? '取消留牌' : pick.as ? '保留原牌' : plan.keep !== undefined ? '改留这张' : '留到下回合'}
        </Action>}
      <Action icon={X} size="sm" onClick={cancel}>取消选择</Action>
    </div>
  </div>;
}

function instruction(hero: Hero, table: Table) {
  if (hero.combat!.mode !== 'tutorial' || hero.combat!.triggerCount) return '';
  if (hero.combat!.round === 1) {
    const hints = {
      mirror: '用截击接近攻，下轮可用返照接魔法。试试把强攻留到下轮。',
      weave: '用守势拦第二招，下轮就能转为回护反击。',
      bloom: '先用截击和守势各接一招，下轮可用回春边打边治疗。',
      edge: '截击对近攻加 2 点。下轮敌人架盾时，把一张牌转为破势。',
      echo: '用集音拦截，回合末可多得 1 枚印记，下轮转为回响。',
      ember: '试试把一张牌转为灼痕，对位后会连续灼烧 3 回合。',
    };
    return ' ' + hints[hero.card.style];
  }
  const style = STYLES[hero.card.style];
  const enemy = table.enemies.find((_, target) =>
    !previewPlan(hero, { plays: [{ index: 0, target, as: 'signature' }] }).lanes[target].reason);
  return enemy ? ' 试试把手牌转为「' + style.skill + '」，对位「' + enemy.name + '」。' : ' ' + style.hint;
}

function Round({ hero, act }: DuelProps) {
  const c = hero.combat!;
  const table = cardTable(hero);
  const { direct, heldGuard } = cardBonuses(hero);
  const [plan, setPlan] = useState<CardPlan>({ plays: [] });
  const [pick, choose] = useState<Picked>();
  const [target, aim] = useState<number>();
  const { plays, keep } = plan;
  const counter = keep === undefined ? undefined : cardStats(hero, table.hand[keep]).counter;
  const hand = useRef<HTMLDivElement>(null);
  const targets = useRef<HTMLDivElement>(null);
  const forecast = previewPlan(hero, plan);
  const complete = plays.length === 2;
  const invalid = forecast.lanes.find(lane => lane.reason)?.reason || (complete && forecast.reason);
  const ready = complete && !forecast.reason && !pick && target === undefined;
  const cancel = () => { choose(undefined); aim(undefined); };
  function navigate(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const { key, currentTarget } = event;
    if (key === 'Escape') {
      cancel();
      return;
    }
    const group = targets.current?.contains(currentTarget) ? targets.current : hand.current;
    const destination = key === 'ArrowUp' ? targets.current : key === 'ArrowDown' ? hand.current :
      key === 'ArrowLeft' || key === 'ArrowRight' ? group : null;
    if (!destination) return;
    const buttons = [...destination.querySelectorAll<HTMLButtonElement>('button:enabled')];
    if (!buttons.length) return;
    event.preventDefault();
    const index = buttons.indexOf(currentTarget);
    const next = index < 0 ? 0 : key === 'ArrowUp' || key === 'ArrowDown' ? index :
      (index + (key === 'ArrowLeft' ? -1 : 1) + buttons.length) % buttons.length;
    buttons[next].focus();
  }
  function update(next: CardPlan) {
    setPlan(next);
    cancel();
  }
  function selectCard(index: number) {
    const as = plays.find(p => p.index === index)?.as;
    const selected = as ? { index, as } : { index };
    if (target !== undefined) {
      const next = assign(plan, selected, target);
      if (next) update(next);
    } else choose(pick?.index === index ? undefined : selected);
  }
  function advice() {
    if (pick) return '点选上方目标完成对位，或先在下方转化。';
    if (target !== undefined) return '已选' + (target === 2 ? '直击本体' : '对位 ' + (target + 1)) + '，请选择手牌，再点目标可取消。';
    if (!complete) return plays.length ? '再选一张手牌，决定拦截还是直击。' : '选一张手牌，再点敌招或直击本体。';
    if (c.round === ROUND_LIMIT) return '最后一轮，请在本轮击败对手。';
    if (!invalid && forecast.damage >= c.enemyHp + forecast.restored) return '本轮将结束战斗，无需留牌。';
    return keep === undefined ? '可留一张未出的手牌到下轮，或选已出的牌换位。' : '已留一张牌。可选另一张改留，或选已出的牌换位。';
  }
  return <div className="space-y-3 [overflow-wrap:anywhere]">
    <section aria-label="当前战局" className={panel + ' @container space-y-3 max-sm:p-3 sm:p-4'}>
      <RoundHeader hero={hero} retreat={() => act('retreat')} />
      <section aria-label="敌方意图与对位" className="space-y-2">
        <div ref={targets} className="grid grid-cols-1 gap-2 @[15rem]:grid-cols-2 @[36rem]:grid-cols-3 sm:gap-3">
          {[0, 1, 2].map(i => {
            const played = plays.find(p => p.target === i);
            const assigned = played && (played.index + 1) + ' · ' + asCard(table, played).name;
            const candidate = pick ? assign(plan, pick, i) : null;
            const locked = pick ? !candidate : complete && !played;
            const lane = candidate ? previewPlan(hero, candidate).lanes[i] : forecast.lanes[i];
            return <TargetCard key={i} target={i} enemy={table.enemies[i]} directBonus={direct} selected={target === i} locked={locked}
              assigned={assigned} lane={lane} trying={!!candidate} onKeyDown={navigate}
              onClick={() => candidate ? update(candidate) : aim(target === i ? undefined : i)} />;
          })}
        </div>
        {c.round < ROUND_LIMIT && <NextMove next={table.next} />}
      </section>
      <section aria-label="手牌" className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-1">
          <h3 className="inline-flex items-center gap-2 font-semibold"><Hand className={'size-4 ' + accent} aria-hidden="true" />手牌 · 已出 {plays.length}/2</h3>
          <Piles hero={hero} />
        </div>
        <div ref={hand} className="grid grid-cols-1 gap-2 @[15rem]:grid-cols-2 @[36rem]:grid-cols-4 sm:gap-3">
          {table.hand.map((original, i) => {
            const assigned = plays.find(p => p.index === i);
            const selected = pick?.index === i;
            return <HandCard key={i} hero={hero} index={i} card={assigned ? asCard(table, assigned) : original}
              selected={selected} assigned={assigned} kept={keep === i} onKeyDown={navigate} onClick={() => selectCard(i)} />;
          })}
        </div>
        <div role="status" aria-atomic="true" className={muted}>
          {advice()}
          {!pick && !complete && target === undefined && instruction(hero, table)}
        </div>
        {pick && <Selection hero={hero} table={table} pick={pick} plan={plan} choose={choose} cancel={cancel} update={update} />}
      </section>
      <section aria-label="出牌预览" className="space-y-2 border-t border-(--app-border-strong) pt-3">
        <div role="status" aria-atomic="true" className="space-y-1">
          {plays.length === 1 && !invalid && <p className={muted}>按当前安排暂估，还差一张手牌。</p>}
          {plays.length > 0 && !invalid && <Outcome hero={hero} forecast={forecast} partial={!complete} />}
          {keep !== undefined && <p className={'flex items-center gap-1 text-sm ' + accent}>
            <Bookmark aria-hidden="true" className="size-4 shrink-0" />已留第 {keep + 1} 张 · {table.hand[keep].name}
            {counter && '，下轮用原牌对位' + ATTACKS[counter] + '时防护 +' + heldGuard}
          </p>}
          {invalid && <Warning text={invalid} />}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Action icon={RotateCcw} size="sm" disabled={!plays.length && keep === undefined && !pick && target === undefined}
            onClick={() => update({ plays: [] })}>重置选择</Action>
          <Action icon={ArrowLeftRight} size="sm" disabled={!complete}
            onClick={() => update({ ...plan, plays: plays.map((p, i) => ({ ...p, target: plays[1 - i].target })) })}>交换对位</Action>
          <Action icon={Swords} main disabled={!ready} className="grow sm:grow-0" onClick={() => act(plan)}>确认出牌</Action>
        </div>
      </section>
    </section>
    {!!c.logs.length && <p className={prose + ' flex items-start gap-2'}><History aria-hidden="true" className="mt-1 size-4 shrink-0" />{c.logs.at(-1)}</p>}
    <Supplies hero={hero} items={table.items} act={act} />
    <DuelReference hero={hero} />
  </div>;
}

export function DuelView({ hero, act }: DuelProps) {
  const c = hero.combat!;
  const round = useRef(c.round);
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (round.current === c.round) return;
    round.current = c.round;
    top.current?.focus({ preventScroll: true });
    top.current?.scrollIntoView?.({ block: 'start' });
  }, [c.round]);
  return <div ref={top} tabIndex={-1} className="scroll-mt-20 outline-none">
    <Round key={hero.id + '/' + c.seed + '/' + c.round} hero={hero} act={act} />
  </div>;
}
