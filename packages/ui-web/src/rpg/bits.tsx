import type { ComponentProps, ReactNode } from 'react';
import { Atom, Check, Eclipse, Feather, Flame, Heart, Orbit, Shield, Swords, type LucideIcon } from 'lucide-react';
import { GROWTH, STYLES, type Blueprint } from '@mahoshojo/domain/rpg';
import { Button } from '../card-library/Button';

export const panel = 'min-w-0 rounded-2xl border border-(--app-border-strong) bg-(--app-surface) p-4 shadow-(--app-shadow-sm) sm:p-6';
export const inset = 'min-w-0 rounded-xl border border-(--app-border-strong) bg-(--app-surface-60) p-4';
export const accent = 'text-(--app-accent-strong)';
export const muted = 'text-sm leading-relaxed text-(--app-text-muted)';
export const prose = 'app-reading text-sm leading-relaxed text-(--app-text-muted) [overflow-wrap:anywhere]';
export const summary = 'cursor-pointer rounded-lg py-2 text-sm font-medium text-(--app-accent-strong) focus-visible:outline-2 focus-visible:outline-offset-2';
export const field = 'block min-h-11 w-full min-w-0 rounded-lg border border-(--app-input-border) bg-(--app-input-bg) px-3 py-2 text-base text-(--app-text) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--app-accent-strong) disabled:opacity-60';
export const styleIcon = { mirror: Eclipse, weave: Shield, edge: Swords, ember: Flame, bloom: Heart, echo: Orbit };

export function Action({ icon: Icon, children, main, selected, className = '', ...props }: ComponentProps<typeof Button> & {
  icon: LucideIcon; main?: boolean; selected?: boolean;
}) {
  return <Button variant={main ? 'neutral' : 'secondary'} aria-pressed={selected} {...props}
    className={'max-w-full scroll-mb-20 whitespace-normal forced-colors:focus-visible:outline-2 forced-colors:focus-visible:outline-solid motion-reduce:transition-none focus-visible:ring-(--app-accent-strong) ' +
      (main ? '' : 'bg-(--app-surface-80) text-(--app-text) dark:bg-(--app-surface-80) dark:text-(--app-text) hover:bg-(--app-surface-strong) dark:hover:bg-(--app-surface-strong) ' +
        (selected ? 'border-(--app-accent-strong) dark:border-(--app-accent-strong) text-(--app-accent-strong) dark:text-(--app-accent-strong) ring-1 ring-(--app-accent-strong) ' :
          'border-(--app-input-border) dark:border-(--app-input-border) hover:border-(--app-accent-strong) ')) + className}>
    <Icon className="size-4 shrink-0" aria-hidden="true" />{children}
  </Button>;
}

export function sectionTitle(Icon: LucideIcon, text: string) {
  return <span className="flex items-center gap-2">
    <Icon className={'size-4 shrink-0 ' + accent} aria-hidden="true" />{text}
  </span>;
}

export function Title({ icon: Icon = Feather, children }: { icon?: LucideIcon; children: ReactNode }) {
  return <h2 className="flex min-w-0 items-center gap-2 text-lg font-bold [overflow-wrap:anywhere]">
    <Icon aria-hidden="true" className={'size-5 shrink-0 ' + accent} />{children}
  </h2>;
}

export function Crest({ card, large = false }: { card: Blueprint; large?: boolean }) {
  const Icon = styleIcon[card.style] ?? Atom;
  return <span aria-hidden="true" className={'relative inline-grid shrink-0 place-items-center ' + accent + (large ? ' aspect-square w-24 max-w-full @xs:w-36' : ' size-9 sm:size-12')}>
    <svg className="absolute inset-0 size-full" viewBox="0 0 120 120" fill="none" stroke="currentColor" strokeWidth="1">
      <circle cx="60" cy="60" r="50" strokeOpacity=".28" />
      <circle cx="60" cy="60" r="45" strokeOpacity=".55" strokeDasharray="2 5.069" />
      <circle cx="60" cy="60" r="33" fill="currentColor" fillOpacity=".07" strokeOpacity=".5" />
      {Array.from({ length: 8 }, (_, i) => <g key={i} transform={'rotate(' + i * 45 + ' 60 60)'}>
        <path d="M60 3 64 14 60 24 56 14Z" fill={i % 2 ? 'none' : 'currentColor'} fillOpacity=".45" />
        {large && <path d="M60 16Q70 37 85 34Q82 19 60 16Z" strokeOpacity=".42" />}
      </g>)}
    </svg>
    <Icon className={large ? 'size-10 @xs:size-12' : 'size-4 sm:size-5'} strokeWidth={1.5} />
  </span>;
}

export function growthLabel(card: Blueprint) {
  return card.curve ? '自定成长' : GROWTH[card.growth];
}

export function CardName({ card, sub }: { card: Blueprint; sub?: ReactNode }) {
  return <div className="flex min-w-0 items-center gap-2 sm:gap-3">
    <Crest card={card} />
    <div className="min-w-0 [overflow-wrap:anywhere]">
      <h3 className="text-base font-semibold sm:text-lg">{card.name}</h3>
      <div className={muted}>{sub ?? [STYLES[card.style].name, growthLabel(card)].join(' · ')}</div>
    </div>
  </div>;
}

export function Meter({ value, max, label, highlight = false }: {
  value: number; max: number; label: string; highlight?: boolean;
}) {
  return <div>
    <div className="mb-1 flex flex-wrap items-baseline justify-between gap-x-2 text-sm tabular-nums">
      <span className="text-(--app-text-muted)">{label}</span><span><strong>{value}</strong> / {max}</span>
    </div>
    <progress aria-label={label} className={'block h-2 w-full appearance-none overflow-hidden rounded-full bg-(--app-input-border) [&::-webkit-progress-bar]:bg-transparent ' +
      (highlight ? 'accent-(--app-accent-strong) [&::-webkit-progress-value]:bg-(--app-accent-strong) [&::-moz-progress-bar]:bg-(--app-accent-strong)' :
        'accent-(--app-text-muted) [&::-webkit-progress-value]:bg-(--app-text-muted) [&::-moz-progress-bar]:bg-(--app-text-muted)')}
      value={value} max={max} />
  </div>;
}

export function Feedback({ children, error }: { children: ReactNode; error?: boolean }) {
  return <div role={error ? 'alert' : 'status'} className={inset + ' flex items-start gap-2 text-sm [overflow-wrap:anywhere]'}>
    {!error && <Check className="size-4 shrink-0" aria-hidden="true" />}
    <div className={error ? accent : ''}>{children}</div>
  </div>;
}
