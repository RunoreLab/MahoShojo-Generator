import { useState } from 'react';
import { ArrowRight, Backpack, BookOpen, Crown, DoorOpen, Flame, HeartPulse, History, Layers, Shield, Sparkles, Sword, Swords, TriangleAlert, X, Zap } from 'lucide-react';
import {
  actionsFor, ATTACKS, enemyStats, heroStats, intentFor, MODES, nextMilestone, ROUND_LIMIT, STYLES,
  techniques, TRIAL_REWARDS, TRIALS, trialGoal, type Command, type DeckAction, type Hero,
} from '@mahoshojo/domain/rpg';
import { DeckLessons } from './DeckView';
import { Action, CardName, Meter, Title, accent, inset, muted, panel, prose, styleIcon, summary } from './bits';

function Log({ rows }: { rows: string[] }) {
  if (!rows.length) return null;
  return <details className={inset}>
    <summary className={summary + ' py-0'}>战斗记录 · {rows.length} 回合</summary>
    <ol className={prose + ' mt-3 space-y-2'}>
      {rows.map((line, index) => <li key={index}>{line}</li>)}
    </ol>
  </details>;
}

function tutorialHint(hero: Hero, moves: Command[]) {
  const c = hero.combat!;
  const sig = moves.find((a) => a.id === 'signature')!;
  if (!c.triggerCount) {
    if (!sig.reason) return '招牌技「' + sig.name + '」已经就绪。' + sig.detail;
    if (hero.card.style === 'weave') return '试着防御，下一回合可以用「回护」反击。';
    if (hero.card.style === 'echo') return '普通攻击和防御都能积攒印记。集齐两枚再用「回响」。';
    if (hero.card.style === 'bloom') return '保持攻势。生命降至四分之三时，用「回春」边打边治疗。';
    return '先积蓄能量，等对手' + (hero.card.style === 'edge' ? '架盾' : '施法') + '时使出「' + sig.name + '」。';
  }
  if (c.enemyHp <= Math.max(...moves.map((m) => m.reason || m.item ? 0 : m.damage))) {
    return '你先出手。能一击击败对手的指令不会受到反击。';
  }
  return '比较指令上的伤害和承伤。优先应对重击，抓住空隙强攻。';
}

function CommandKey({ move, hero, act }: { move: Command; hero: Hero; act: (id: string) => void }) {
  const special = move.id === 'signature' || move.id === 'web';
  const icon = move.item ? Backpack : move.id === 'guard' ? Shield : move.id === 'basic' ? Sword
    : move.id === 'strong' ? Swords : special ? styleIcon[hero.card.style] : Sparkles;
  const cost = [
    move.item ? '剩 ' + hero.bag[move.item] : move.energy ? (move.energy > 0 ? '+' : '−') + Math.abs(move.energy) + ' 能量' : '不耗能量',
    move.marks < 0 ? '−' + -move.marks + ' 印记' : '',
    move.cooldown && !move.reason?.startsWith('冷却') ? '冷却 ' + move.cooldown : '',
  ].filter(Boolean).join(' · ');
  const lethal = hero.combat && move.received >= hero.combat.hp + move.healed;
  return <Action icon={icon} disabled={Boolean(move.reason)} onClick={() => act(move.id)}
    aria-label={move.name + '，' + cost + '，' + (move.reason ?? '伤害 ' + move.damage + '，承伤 ' + move.received)}
    className={'h-full w-full min-w-0 items-start justify-start gap-2 px-2 py-2 text-left disabled:opacity-80 sm:px-3 sm:py-3 [&>svg]:mt-1 ' +
      (special && !move.reason ? 'border-(--app-accent-strong) dark:border-(--app-accent-strong)' : '')}>
    <span className="min-w-0 grow space-y-1 [overflow-wrap:anywhere]">
      <span className={'block text-base font-bold ' + (special ? accent : '')}>{move.name}</span>
      <span className="block text-xs font-normal text-(--app-text-muted)">{cost}</span>
      {move.reason ? <span className="block text-sm font-normal text-(--app-text-muted)">{move.reason}</span> :
        <span className="flex flex-wrap gap-x-2 gap-y-1 tabular-nums">
          <span>伤害 {move.damage}</span><span className={lethal ? accent : ''}>承伤 {move.received}{lethal && ' · 危险'}</span>
          {move.healed > 0 && <span>恢复 {move.healed}</span>}
          {move.restored > 0 && <span>敌方恢复 {move.restored}</span>}
        </span>}
      {move.item && <span className="block text-xs font-normal text-(--app-text-muted)">{move.detail}</span>}
      {!move.reason && move.notes.length > 0 && <span className={'block text-xs ' + accent}>{move.notes.join(' · ')}</span>}
    </span>
  </Action>;
}

export function BattleView({ hero, act }: { hero: Hero; act: (id: string) => void }) {
  const [leaving, setLeaving] = useState(false);
  const c = hero.combat!;
  const intent = intentFor(hero);
  const actions = actionsFor(hero);
  const commands = actions.filter((m) => !m.item);
  const stats = heroStats(hero);
  const foe = enemyStats(c);
  const style = STYLES[hero.card.style];
  const status = [c.barrier ? '护身 ' + c.barrier : '', c.guarded ? '已防御' : '', c.exhausted ? '技能封锁' : ''].filter(Boolean);
  return <div className="space-y-3 sm:space-y-4">
    <p className={muted}>正在继续旧版战斗。本场沿用单行动规则，下一场改用手牌。</p>
    <section aria-label="当前战局" className={panel + ' space-y-3 max-sm:p-3 sm:space-y-4'}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Title icon={Swords}>{MODES[c.mode]} · 第 {c.round} / {ROUND_LIMIT} 回合</Title>
        {!leaving && <Action icon={DoorOpen} size="sm" onClick={() => setLeaving(true)}>撤退</Action>}
        {leaving && <div className="flex flex-wrap items-center gap-2">
          <span className={muted}>撤退没有收益，已用道具不返还。</span>
          <Action icon={DoorOpen} onClick={() => act('retreat')}>确认撤退</Action>
          <Action icon={X} onClick={() => setLeaving(false)}>继续战斗</Action>
        </div>}
      </div>
      <div className="grid grid-cols-2 gap-3 sm:gap-8">
        <div className="min-w-0 space-y-2">
          <CardName card={hero.card} sub={'我方 · ' + (c.mode === 'trial' ? c.level : hero.level) + ' 级'} />
          <Meter label="生命" value={c.hp} max={stats.hp} highlight />
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm tabular-nums">
            <span className={'flex items-center gap-1 font-medium ' + accent}>
              <Zap className="size-4" aria-hidden="true" />能量 {c.energy}/3
            </span>
            <span>印记 {c.marks}/3</span>{status.map((s) => <span key={s}>{s}</span>)}
          </div>
        </div>
        <div className="min-w-0 space-y-2">
          <CardName card={c.foe} sub={'对手 · ' + c.level + ' 级'} />
          <Meter label="生命" value={c.enemyHp} max={foe.hp} />
          <div className={muted + ' flex flex-wrap items-center gap-2'}>
            <span>攻击 {foe.attack}</span><span>印记 {c.enemyMarks}/3</span>
            {c.burn > 0 && <span className={'inline-flex items-center gap-1 ' + accent}>
              <Flame className="size-4" aria-hidden="true" />灼烧 {c.burn}
            </span>}
          </div>
        </div>
      </div>
      <div role="status" aria-atomic="true" className="space-y-2">
        <div className="rounded-xl border-l-4 border-(--app-accent-strong) bg-(--app-surface-60) px-3 py-2">
          <div className="flex flex-wrap items-center gap-2">
            <TriangleAlert className={'size-4 shrink-0 ' + accent} aria-hidden="true" />
            <span className={muted}>敌方意图</span><strong className="[overflow-wrap:anywhere]">{intent.name}</strong>
            <span className={'text-sm font-medium ' + accent}>{ATTACKS[intent.kind]} · 基础伤害 {intent.damage}</span>
          </div>
          {(intent.special || intent.skill || intent.heavy || intent.kind === 'guarding') &&
            <p className={prose}>{intent.hint}</p>}
        </div>
        {c.mode === 'tutorial' && <p className={prose}>{tutorialHint(hero, actions)}</p>}
        {c.mode === 'trial' && <p className={prose}>获胜前施展「{style.skill}」{c.triggerCount} / {trialGoal(c.level)} 次。每次额外恢复 10% 生命。</p>}
      </div>
    </section>
    <section aria-label="下达指令" className={'grid grid-cols-2 gap-2 sm:gap-3 ' +
      (commands.length === 4 || commands.length >= 7 ? 'lg:grid-cols-4' : 'lg:grid-cols-3')}>
      {commands.map((move) => <CommandKey key={move.id} move={move} hero={hero} act={act} />)}
    </section>
    {c.logs.length > 0 && <p className={inset + ' ' + prose} aria-live="polite">{c.logs.at(-1)}</p>}
    {actions.some((m) => m.item) && <details className={inset}>
      <summary className={summary + ' py-0'}>{c.usedItem ? '本场已使用道具' : '使用道具 · 每场限一件，占用一回合'}</summary>
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
        {actions.filter((move) => move.item).map((move) => <CommandKey key={move.id} move={move} hero={hero} act={act} />)}
      </div>
    </details>}
    <details className={inset}>
      <summary className={summary + ' py-0'}>指令说明与战斗规则</summary>
      <p className={prose + ' mt-3'}>我方先行动，击败对手即可免受反击。每回合选一项，普通攻击和防御都能恢复能量与印记。
        每场限用一件道具。第 {ROUND_LIMIT} 回合结束仍未分胜负则挑战失败。战后生命自动恢复。</p>
      <dl className="mt-3 grid gap-3 sm:grid-cols-2">
        {actions.map((m) => <div key={m.id}>
          <dt className="font-medium">{m.name}</dt><dd className={prose}>{m.detail}</dd>
        </div>)}
      </dl>
    </details>
    <Log rows={c.logs} />
  </div>;
}

export function BattleSummary({ hero, retry, finish, changeDeck }: {
  changeDeck?: (action: DeckAction) => void;
  hero: Hero; retry?: () => void; finish: (tab: 'challenge' | 'growth' | 'deck') => void;
}) {
  const r = hero.result!;
  const won = r.outcome === 'win';
  const learned = techniques(hero.card).filter((s) => s.level > r.previousLevel && s.level <= hero.level);
  const next = nextMilestone(hero);
  const reward = TRIALS.findIndex((l) => r.level === l);
  return <div className="mx-auto max-w-2xl space-y-4">
    <section className={panel + ' space-y-4'}>
      <div className="flex items-center gap-3">
        {won ? <Crown className={'size-8 shrink-0 ' + accent} aria-hidden="true" /> : <HeartPulse className="size-8 shrink-0" aria-hidden="true" />}
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <h2 className="text-2xl font-bold">{won ? r.firstClear ? '首次战胜' : '战斗胜利' : r.outcome === 'retreat' ? '已撤退' : '挑战未通过'}</h2>
          <p className={muted}>{r.name} · {r.level} 级 · {r.rounds} 回合</p>
        </div>
      </div>
      <p className={prose}>{r.summary} 生命和状态已恢复。</p>
      <div className={inset + ' space-y-2'}>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 font-semibold tabular-nums">
          <span>经验 +{r.xp}</span><span>金币 +{r.coins}</span>
          {r.previousLevel < hero.level && <span className={accent}>升至 {hero.level} 级</span>}
        </div>
        {learned.map((s) => <p key={s.slot} className={prose}>习得「{s.name}」{hero.techniques.includes(s.slot) ? '，已自动装配。' : '，可在成长页装配。'}</p>)}
        {r.firstClear && r.mode === 'trial' && <p className={prose}>试炼奖励 · {TRIAL_REWARDS[reward]}</p>}
        {next && <p className={muted}>下一目标 · {next.level} 级 {next.name}</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        <Action main icon={ArrowRight} onClick={() => finish('challenge')}>选择下一场</Action>
        <Action icon={BookOpen} onClick={() => finish('growth')}>查看成长</Action>
        <Action icon={Layers} onClick={() => finish('deck')}>调整牌组</Action>
        {retry && <Action icon={History} onClick={retry}>再战一次</Action>}
      </div>
    </section>
    {won && r.mode === 'duel' && changeDeck && <DeckLessons hero={hero} foeId={r.foeId} change={changeDeck} />}
    <Log rows={r.logs} />
  </div>;
}
