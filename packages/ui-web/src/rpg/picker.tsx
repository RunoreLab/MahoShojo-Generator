import { useState, type ReactNode } from 'react';
import { ArrowRight, BookOpen, Check, ChevronDown, ChevronUp, FilePlus2, Search, Sparkles } from 'lucide-react';
import {
  baseStats, PRESETS, STYLES, cardInfo, techniques, type Blueprint,
} from '@mahoshojo/domain/rpg';
import { Action, Crest, Title, accent, field, growthLabel, inset, muted, panel, prose, styleIcon, summary } from './bits';

export function SkillList({ card }: { card: Blueprint }) {
  return <ol className="mt-2 space-y-3">
    {techniques(card).map((s) => {
      const info = cardInfo({ id: 'preview', name: s.name, kind: s.effect, skill: s });
      return <li key={s.slot} className="border-l-2 border-(--app-input-border) pl-3">
        <div className="text-sm [overflow-wrap:anywhere]"><strong>{s.level} 级 · {s.name}</strong>　{info.cost} 能量 · {info.spend} 印记 · 交锋 {info.clash}</div>
        <p className={muted}>{info.hint}</p>
        <p className={prose}>「{s.source}」</p>
      </li>;
    })}
  </ol>;
}

export function GrowthPreview({ card }: { card: Blueprint }) {
  const { curve } = card;
  if (!curve) return null;
  return <section aria-label="阶段配点" className={inset + ' @container space-y-2'}>
    <h3 className="text-sm font-semibold">成长路线 · 未装备饰品</h3>
    <ol className="grid gap-2 @min-[22rem]:grid-cols-3">
      {([['start', 1], ['mid', 15], ['end', 30]] as const).map(([stage, level]) => {
        const stats = baseStats(card, level);
        const points = curve[stage];
        return <li key={stage} className="flex flex-wrap items-baseline justify-between gap-1 text-sm tabular-nums @min-[22rem]:block">
          <strong className={accent}>{level} 级 · {points > 0 ? '强攻' : points < 0 ? '坚韧' : '均衡'}{points ? ' ' + Math.abs(points) : ''}</strong>
          <span className="flex flex-wrap gap-x-2 @min-[22rem]:mt-1"><span>生命 {stats.hp}</span><span>攻击 {stats.attack}</span></span>
        </li>;
      })}
    </ol>
    <p className={muted}>每阶段最多偏向一侧 10 点。偏强攻会降低同级生命，偏坚韧会降低同级攻击，阶段之间逐级过渡。</p>
  </section>;
}

export function Portrait({ card, children }: { card: Blueprint; children?: ReactNode }) {
  const stats = baseStats(card, 1);
  const style = STYLES[card.style];
  return <section aria-label="成长方案预览" className={panel + ' @container flex flex-col gap-4'}>
    <div className="flex flex-col items-center gap-3 @xs:flex-row">
      <Crest card={card} large />
      <div className="min-w-0 max-w-full text-center [overflow-wrap:anywhere] @xs:text-left">
        <p className={'text-sm font-medium ' + accent}>
          {{ preset: '预设角色', ai: 'AI 提炼', manual: '本地模板' }[card.origin]} · {growthLabel(card)}
        </p>
        <h2 className="my-1 font-(family-name:--app-font-serif) text-3xl font-bold">{card.name}</h2>
        {!card.curve && <p className={muted}>1 级　生命 {stats.hp}　攻击 {stats.attack}</p>}
      </div>
    </div>
    <GrowthPreview card={card} />
    {card.origin !== 'manual' && <p className={prose}>{card.trait}</p>}
    <div className={inset}>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Sparkles className={'size-4 ' + accent} aria-hidden="true" />
        <strong>招牌技 · {style.skill}</strong><span className={muted}>{style.name}流派</span>
      </div>
      <p className={prose + ' mt-1'}>{style.hint}</p>
      <details className="mt-1">
        <summary className={summary}>查看成长招式与出处</summary>
        <SkillList card={card} />
      </details>
    </div>
    {card.caution && <p className={prose}>{card.caution}</p>}
    {children}
  </section>;
}

export function Catalogue({ library, selected, onSelect, onCustom, title, expanded = false, defeated }: {
  library: Blueprint[]; selected?: Blueprint; onSelect: (card: Blueprint) => void;
  onCustom: () => void; title: string; expanded?: boolean; defeated?: ReadonlySet<string>;
}) {
  const [all, setAll] = useState(expanded);
  const [query, setQuery] = useState('');
  const [unbeaten, setUnbeaten] = useState(false);
  const [mine, setMine] = useState(Boolean(selected && library.some((card) => card.id === selected.id)));
  const list = mine ? library : unbeaten ? PRESETS.filter((c) => !defeated?.has(c.id)) : PRESETS;
  const filter = query.trim().toLowerCase();
  const filtered = filter
    ? list.filter((c) => [c.name, c.trait, STYLES[c.style].name, ...c.skills.map((s) => s.name)].join(' ').toLowerCase().includes(filter))
    : list;
  const cards = all || filter || mine ? filtered : filtered.slice(0, 6);
  return <section className={panel + ' space-y-4'}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Title icon={BookOpen}>{title}</Title>
      <Action onClick={onCustom} icon={FilePlus2}>导入角色卡</Action>
    </div>
    {library.length > 0 && <div className="flex flex-wrap gap-2">
      <Action icon={Sparkles} selected={!mine} onClick={() => setMine(false)}>预设 · {PRESETS.length}</Action>
      <Action icon={BookOpen} selected={mine} onClick={() => setMine(true)}>我的方案 · {library.length}</Action>
    </div>}
    {defeated && !mine && <label className="flex cursor-pointer flex-wrap items-center gap-2 text-sm text-(--app-text-muted)">
      <input type="checkbox" aria-label="只看未战胜的预设" className="size-4 accent-(--app-accent-strong)" checked={unbeaten}
        onChange={(e) => setUnbeaten(e.target.checked)} />只看未战胜的预设 · 还剩 {PRESETS.length - defeated.size} 位
    </label>}
    <label className="relative block">
      <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-3 size-5 text-(--app-text-subtle)" />
      <input type="search" className={field + ' pl-10'} placeholder="搜索名字、流派或招式" aria-label="搜索角色"
        value={query} onChange={(e) => setQuery(e.target.value)} />
    </label>
    {cards.length === 0 && <p role="status" className={muted}>{unbeaten && !mine && defeated?.size === PRESETS.length ? '已集齐全部预设首胜。' : '没有找到匹配的角色。'}</p>}
    <div className="grid max-h-80 grid-cols-2 gap-2 overflow-y-auto p-1">
      {cards.map((card) => {
        const active = selected?.id === card.id;
        return <Action key={card.id} selected={active} icon={styleIcon[card.style]} onClick={() => onSelect(card)}
          className="min-h-16 min-w-0 justify-start gap-2 text-left">
          <span className="min-w-0 grow [overflow-wrap:anywhere]">
            <span className="block font-semibold">{card.name}</span>
            <span className="text-xs text-(--app-text-muted)">{STYLES[card.style].name} · {growthLabel(card)}{defeated?.has(card.id) && ' · 已胜'}</span>
          </span>
          {active && <Check aria-hidden="true" className="size-4 shrink-0" />}
        </Action>;
      })}
    </div>
    {!mine && !filter && list.length > 6 && <Action icon={all ? ChevronUp : ChevronDown} className="w-full" onClick={() => setAll(!all)} aria-expanded={all}>
      {all ? '收起其余预设' : '查看全部 ' + list.length + ' 个预设'}
    </Action>}
  </section>;
}

export function NewHero({ library, onChoose, onCustom }: {
  library: Blueprint[]; onChoose: (card: Blueprint) => void; onCustom: () => void;
}) {
  const [selected, setSelected] = useState(PRESETS[0]);
  return <div className="space-y-5">
    <div className="space-y-2">
      <h2 className="text-2xl font-bold">选一位角色，开始第一场战斗</h2>
      <p className={prose}>从 1 级开始，逐步学会卡里的招式。每轮四张手牌选两张，迎击敌招或直击本体。战胜预设对手还能学习新招。</p>
    </div>
    <div className="grid items-start gap-4 lg:grid-cols-2">
      <Catalogue title="选择角色" selected={selected} onSelect={setSelected} library={library} onCustom={onCustom} />
      <Portrait card={selected}>
        <Action main icon={ArrowRight} className="min-h-12 w-full" onClick={() => onChoose(selected)}>
          <span className="[overflow-wrap:anywhere]">以{selected.name}开始初战</span>
        </Action>
        <p className={muted}>预设和已有方案无需 AI。每个角色独立存档，每场战斗后自动恢复。</p>
      </Portrait>
    </div>
  </div>;
}
