import type { KeyboardEventHandler } from 'react';
import { Shield, Sword, Swords } from 'lucide-react';
import { ATTACKS, cardStats, type BattleCard, type CardPlay, type Hero } from '@mahoshojo/domain/rpg';
import { Button } from '../card-library/Button';
import { CardArt, artId } from './Art';
import { accent } from './bits';

type Stats = ReturnType<typeof cardStats>;

export function costLabel(stats: Stats) {
  return [stats.cost > 0 && '耗能 ' + stats.cost, stats.spend > 0 && '耗印 ' + stats.spend].filter(Boolean).join(' · ');
}

export function HandCard({ hero, card, index, selected, assigned, kept, deckLabel, onClick, onKeyDown }: {
  hero: Hero; card: BattleCard; index: number; selected?: boolean; assigned?: CardPlay; kept?: boolean;
  deckLabel?: string; onClick: () => void; onKeyDown?: KeyboardEventHandler<HTMLButtonElement>;
}) {
  const stats = cardStats(hero, card);
  const tag = deckLabel ?? (assigned ? assigned.target === 2 ? '直击' : '对位 ' + (assigned.target + 1)
    : kept ? '已留牌' : selected ? '已选中' : card.held ? '上轮留牌' : '');
  const ability = stats.counter ? '对' + ATTACKS[stats.counter] + ' +2' : '';
  const label = [(deckLabel ? '牌组 ' : '手牌 ') + (index + 1) + ' · ' + card.name, selected && '已选中', tag !== '已选中' && tag, '攻击 ' + stats.attack, '防护 ' + stats.guard, '交锋 ' + stats.clash,
    card.held && tag !== '上轮留牌' && '上轮留牌', ability, costLabel(stats), stats.hint].filter(Boolean).join('，');
  return <Button aria-label={label} aria-pressed={deckLabel ? undefined : selected} aria-haspopup={deckLabel ? 'dialog' : undefined} onClick={onClick} onKeyDown={onKeyDown}
    className={'flex h-full min-w-0 scroll-mt-20 scroll-mb-20 [overflow-wrap:anywhere] flex-col items-stretch justify-start gap-0 overflow-hidden whitespace-normal rounded-xl border bg-(--app-surface-strong) p-0 text-left text-(--app-text) shadow-(--app-shadow-sm) hover:border-(--app-accent-strong) hover:bg-(--app-surface) focus-visible:ring-(--app-accent-strong) forced-colors:focus-visible:outline-2 forced-colors:focus-visible:outline-solid ' +
      (selected ? 'border-(--app-accent-strong) ring-2 ring-(--app-accent-strong) forced-colors:outline-2' :
        assigned || kept ? 'border-(--app-accent-strong)' : 'border-(--app-input-border)')}>
    <span className="relative block h-12 w-full overflow-hidden bg-(--creator-subpanel-muted-bg) sm:h-20">
      <CardArt id={artId(hero, card)} kind={card.kind} />
      <span className="absolute top-1 left-1 grid size-6 place-items-center rounded-full bg-(--app-surface-strong) text-xs font-bold tabular-nums">{index + 1}</span>
    </span>
    <span className="flex grow flex-col gap-1 p-2 sm:p-3">
      <span className="flex flex-wrap items-center justify-between gap-x-2">
        <strong className="text-base">{card.name}</strong>{tag && <strong className={'text-xs ' + accent}>{tag}</strong>}
      </span>
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm tabular-nums">
        <span className="inline-flex items-center gap-1"><Sword className="size-4" aria-hidden="true" />{stats.attack}</span>
        <span className="inline-flex items-center gap-1"><Shield className="size-4" aria-hidden="true" />{stats.guard}</span>
        <span className={'inline-flex items-center gap-1 ' + accent}><Swords className="size-4" aria-hidden="true" />{stats.clash}</span>
      </span>
      {(ability || costLabel(stats)) && <span className="text-xs text-(--app-text-muted)">{[ability, costLabel(stats)].filter(Boolean).join(' · ')}</span>}
    </span>
  </Button>;
}
