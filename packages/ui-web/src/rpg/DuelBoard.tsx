import { useState, type KeyboardEventHandler } from 'react';
import { ArrowUpRight, Crosshair, DoorOpen, Eye, Layers, Shield, Sparkles, Sword, Swords, TriangleAlert, X, Zap } from 'lucide-react';
import {
  ATTACKS, cardBonuses, cardStats, deckFor, enemyStats, heroStats, MODES, ROUND_LIMIT, STYLES, trialGoal,
  type CardPreview, type EnemyCard, type Hero,
} from '@mahoshojo/domain/rpg';
import { BaseModal } from '../modal';
import { Action, Crest, Meter, Title, accent, inset, muted, prose, summary } from './bits';

type Lane = CardPreview['lanes'][number];

export function RoundHeader({ hero, retreat }: { hero: Hero; retreat: () => void }) {
  const c = hero.combat!;
  const [leaving, setLeaving] = useState(false);
  const web = (c.mode === 'boss' || c.mode === 'master') && c.foe.id === 'C05';
  const state = [c.barrier && '护身 ' + c.barrier, c.guarded && '已防御', c.exhausted && '技能封锁',
    c.savedOnce && '已用不屈'].filter(Boolean);
  return <header className="space-y-2">
    <div className="flex flex-wrap items-center justify-between gap-1 max-sm:[&>h2]:text-base">
      <Title icon={Swords}>{MODES[c.mode]} · 第 {c.round} / {ROUND_LIMIT} 回合</Title>
      <Action size="sm" icon={leaving ? X : DoorOpen} aria-expanded={leaving} onClick={() => setLeaving(!leaving)}>
        {leaving ? '继续战斗' : '撤退'}
      </Action>
    </div>
    {leaving && <div className={inset + ' flex flex-wrap items-center justify-between gap-2'}>
      <span className={prose}>撤退没有收益，已用道具不返还。</span>
      <Action icon={DoorOpen} onClick={retreat}>确认撤退</Action>
    </div>}
    <div className="grid grid-cols-1 gap-3 @[15rem]:grid-cols-2 sm:gap-8">
      {[hero.card, c.foe].map((card, i) => <div className="min-w-0" key={i}>
        <div className="flex min-w-0 items-center gap-2">
          <span className="hidden sm:block"><Crest card={card} /></span>
          <div className="min-w-0 grow">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <h3 className="font-semibold">{card.name}</h3>
              <span className="text-xs text-(--app-text-muted)">{i ? '敌方' : '我方'} · {i || c.mode === 'trial' ? c.level : hero.level} 级</span>
            </div>
            <Meter label={i ? '敌方生命' : '我方生命'} value={i ? c.enemyHp : c.hp}
              max={i ? enemyStats(c).hp : heroStats(hero).hp} highlight={!i} />
          </div>
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm tabular-nums">
          {!i ? <>
            <span className={'inline-flex items-center gap-1 ' + accent}><Zap aria-hidden="true" className="size-4" />能量 {c.energy}/3</span>
            <span>印记 {c.marks}/3</span>{state.map(s => <span key={String(s)}>{s}</span>)}
          </> : <>
            <span>印记 {c.enemyMarks}/3</span>
            {c.broken && <span className={accent}>{web ? '蛛网已破' : '破绽增伤 25%'}</span>}
            {c.burn > 0 && <span className={accent}>灼烧 {c.burn} 回合</span>}
            {c.enemyExhausted && <span>技能封锁</span>}
          </>}
        </div>
      </div>)}
    </div>
    {c.mode === 'trial' && <p className={prose}>获胜前施展「{STYLES[hero.card.style].skill}」{c.triggerCount} / {trialGoal(c.level)} 次，每次额外恢复 10% 生命。</p>}
  </header>;
}

export function NextMove({ next }: { next: EnemyCard }) {
  return <p className="flex flex-wrap items-center gap-x-2 text-sm">
    <span className={'inline-flex items-center gap-1 ' + muted}><Eye className="size-4" aria-hidden="true" />下轮预告</span>
    <strong>{next.name}</strong><span>{ATTACKS[next.kind]} · 交锋 {next.clash} · 伤害 {next.damage}</span>
  </p>;
}

const targetIcon = { physical: Sword, magic: Sparkles, guarding: Shield };

export function TargetCard({ target, enemy, directBonus, assigned, lane, trying, selected, locked, onClick, onKeyDown }: {
  target: number; enemy?: EnemyCard; directBonus: number; assigned?: string; lane: Lane; trying: boolean;
  selected: boolean; locked: boolean; onClick: () => void; onKeyDown: KeyboardEventHandler<HTMLButtonElement>;
}) {
  const title = enemy ? '对位 ' + (target + 1) + ' · ' + enemy.name : '直击本体';
  const threat = enemy ? [ATTACKS[enemy.kind], '交锋 ' + enemy.clash, '伤害 ' + enemy.damage, enemy.healing && '回复 ' + enemy.healing]
    .filter(Boolean).join(' · ') : '攻击 +' + directBonus + ' · 放弃一次拦截，承伤后出手';
  const forecast = (trying || assigned) && (lane.reason ? [lane.reason] : [
    enemy && (lane.success ? '交锋成功' : '未达门槛') + ' ' + lane.clash + '/' + enemy.clash,
    '伤害 ' + lane.damage, enemy && '承伤 ' + lane.received,
  ].filter(Boolean));
  const open = enemy && locked && !assigned ? '未拦截 · 承伤 ' + lane.received : '';
  const hint = enemy && (enemy.special || enemy.skill || enemy.heavy || enemy.kind === 'guarding') ? enemy.hint : '';
  return <Action icon={enemy ? targetIcon[enemy.kind] : Crosshair} selected={selected} disabled={locked}
    aria-label={[title, threat, hint, assigned, trying && '试放预览', forecast && forecast.join('，'), open, selected && '待选手牌'].filter(Boolean).join('，')}
    onClick={onClick} onKeyDown={onKeyDown} className={'scroll-mt-20 h-full w-full min-w-0 items-start justify-start gap-1 rounded-xl px-2 py-2 text-left sm:gap-2 sm:p-3 [&>svg]:mt-1 ' +
      (!enemy ? 'col-span-full @[36rem]:col-span-1 ' : 'disabled:border-dashed disabled:opacity-100 ') +
      (assigned && !selected ? 'border-(--app-accent-strong) dark:border-(--app-accent-strong)' : '')}>
    <span className="flex min-w-0 grow flex-col gap-1">
      <span className="flex flex-wrap items-center gap-x-2">
        <strong className="text-base">{enemy ? (target + 1) + ' · ' + enemy.name : title}</strong>
        {enemy ? <span className="text-xs text-(--app-text-muted)">{ATTACKS[enemy.kind]}</span> : <span>{threat}</span>}
      </span>
      {enemy && <span className="flex flex-wrap gap-x-2 text-xs tabular-nums sm:text-sm">
        <span>交锋 {enemy.clash}</span><span>伤害 {enemy.damage}</span>
        {enemy.healing > 0 && <span>回复 {enemy.healing}</span>}
      </span>}
      {hint && <span className="text-xs font-normal text-(--app-text-muted)">{hint}</span>}
      {(assigned || selected || forecast || open) && <span className={'flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 border-t border-(--app-border-strong) pt-1 ' + accent}>
        {assigned && <span className="inline-flex min-w-0 max-w-full items-center gap-1">
          <ArrowUpRight className="size-4 shrink-0" aria-hidden="true" /><span className="min-w-0">{assigned}</span>
        </span>}
        {selected && <span>待选手牌</span>}
        {forecast && <span className="flex min-w-0 flex-wrap gap-x-2 text-xs tabular-nums">
          {trying && <span>试放</span>}{forecast.map((part, i) => <span key={i}>{part}</span>)}
        </span>}
        {open && <span className="text-xs tabular-nums">{open}</span>}
      </span>}
    </span>
  </Action>;
}

export function Piles({ hero }: { hero: Hero }) {
  const [open, setOpen] = useState(false);
  const c = hero.combat!;
  const { draw, discard } = c.cards!;
  return <>
    <Action icon={Layers} size="sm" aria-haspopup="dialog" onClick={() => setOpen(true)}
      aria-label={'查看牌堆 ' + draw.length + ' 张，弃牌 ' + discard.length + ' 张'}>
      牌堆 {draw.length} · 弃牌 {discard.length}
    </Action>
    {open && <BaseModal isOpen title="剩余的牌" maxWidthClassName="max-w-lg" onClose={() => setOpen(false)}>
      <p className={prose}>按牌组编号排列，实际抽取顺序未知。回合结束时，除了留牌，其余手牌都会进入弃牌堆。抽空牌堆后从弃牌重新洗牌。</p>
      {[draw, discard].map((indices, i) => <section className="mt-4 space-y-2" key={i}>
        <h3 className="font-semibold">{i ? '弃牌' : '牌堆'} · {indices.length} 张</h3>
        {indices.length > 0 && <ul className="space-y-2">
          {deckFor(hero).map((card, position) => {
            // Map over the public deck, never over the ordered draw pile.
            if (!indices.includes(position)) return null;
            const stats = cardStats(hero, card);
            return <li key={position} className="flex flex-wrap justify-between gap-x-2 border-t border-(--app-input-border) pt-2 text-sm [overflow-wrap:anywhere]">
              <span>{position + 1} · {card.name}</span>
              <span className={muted}>攻 {stats.attack} · 防 {stats.guard} · 交锋 {stats.clash}{stats.counter && ' · 对' + ATTACKS[stats.counter] + ' +2'}</span>
            </li>;
          })}
        </ul>}
      </section>)}
    </BaseModal>}
  </>;
}

export function DuelReference({ hero }: { hero: Hero }) {
  const bonus = cardBonuses(hero);
  const c = hero.combat!;
  return <>
    {c.logs.length > 0 && <details className={inset}>
      <summary className={summary + ' py-0'}>战斗记录 · {c.logs.length} 回合</summary>
      <ol className={prose + ' mt-3 space-y-2'}>
        {c.logs.map((line, i) => <li key={i}>{line}</li>)}
      </ol>
    </details>}
    <details className={inset}>
      <summary className={summary + ' py-0'}>交锋、直击与留牌规则</summary>
      <ul className={prose + ' mt-3 list-disc space-y-2 pl-5'}>
        <li>用鼠标或触屏点选，也可用 Tab 移动、空格选定。手牌和目标之间按上下键切换，同一区域按左右键切换。按 Esc 取消选中。</li>
        <li>每轮打出两张不同的手牌。各拦一招，或拿一张直击本体。确认前可以交换、撤下或替换。</li>
        <li>牌面从左到右是攻击、防护、交锋值。针对的类型相符时交锋值加 2。达到敌牌门槛时，攻击 +{bonus.attack}、防护 +{bonus.guard}。未达到仍有基础效果。</li>
        <li>先结算对位。对手若还活着就会还击，随后我方存活才能直击。直击时攻击 +{bonus.direct}，却无法拦截敌招。</li>
        <li>点选手牌可临时转成普通攻击、防御或符合条件的技能。{STYLES[hero.card.style].skill}是你的招牌技。{STYLES[hero.card.style].hint}</li>
        <li>能量、印记在每轮结算后各回 1 点，上限 3 点。本轮要用的资源需提前攒够。招牌技和破晓只能对位。</li>
        <li>可以留一张未打出的牌。其余手牌进弃牌堆，下一轮补至四张。牌堆抽空时重新洗入弃牌。</li>
        <li>上轮留牌按原招对位它针对的类型时，防护额外 +{bonus.heldGuard}。转化或直击时没有这项加成。</li>
        <li>道具每场限用一件，独占一轮。第 {ROUND_LIMIT} 回合仍未取胜则挑战失败。战后生命自动恢复。</li>
      </ul>
    </details>
  </>;
}

export function Warning({ text }: { text: string }) {
  return <span className={'inline-flex items-start gap-1 font-medium ' + accent}>
    <TriangleAlert aria-hidden="true" className="mt-1 size-4 shrink-0" />{text}
  </span>;
}
