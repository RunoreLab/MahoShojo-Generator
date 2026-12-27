'use client';

import { useEffect, useRef, useState, type ComponentType } from 'react';
import { Archive as ArchiveIcon, ArrowLeft, BookOpen, Download, HardDrive, LoaderCircle, RefreshCw } from 'lucide-react';
import {
  activeHero, enlist, playTurn, playCards, PRESETS, prepare, prepareDeck, remember, startDuel, updateHero,
  type Blueprint, type Encounter, type Hero,
} from '@mahoshojo/domain/rpg';
import type { RpgStorage } from '@mahoshojo/domain/rpg/storage';
import { Archive, type DownloadSave } from './Archive';
import { BattleSummary, BattleView } from './BattleView';
import { DuelView } from './DuelView';
import { Home, type Tab } from './Home';
import { Workshop } from './Workshop';
import { Action, Feedback, accent, muted, panel, prose } from './bits';
import { createHeroId } from './heroId';
import { NewHero } from './picker';
import type { RpgLibraryProps, RpgSourcePanelProps } from './ports';
import { useSession, type Protection } from './useSession';

export { createRpgProtection, isRpgBusy, needsRpgGuard, type RpgProtection } from './useSession';

type Page = 'play' | 'saves' | 'new' | 'custom-hero' | 'custom-enemy';

export interface RpgPageProps {
  storage: RpgStorage;
  SourcePanel: ComponentType<RpgSourcePanelProps>;
  Library: ComponentType<RpgLibraryProps>;
  protection: Protection;
  download: DownloadSave;
}

function replay(hero: Hero, library: Blueprint[]): Encounter | undefined {
  const r = hero.result;
  if (!r) return;
  if (r.mode === 'trial') return { mode: 'trial', level: r.level };
  if (r.mode === 'boss' || r.mode === 'master') return { mode: r.mode, id: r.foeId };
  if (r.mode === 'tutorial') return { mode: 'tutorial' };
  const card = [...PRESETS, ...library].find((c) => c.id === r.foeId);
  if (card) return { mode: 'duel', card, offset: r.level - r.previousLevel };
}

export function RpgPage({ storage, protection, SourcePanel, Library, download }: RpgPageProps) {
  const { data, apply, saving, failed, error, raw, reload, retry, setError } = useSession(storage, protection);
  const [page, setPage] = useState<Page>('play');
  const [tab, setTab] = useState<Tab>('challenge');
  const [generating, setGenerating] = useState(false);
  const [opponentId, setOpponentId] = useState('');
  const hero = data && activeHero(data);
  const custom = page === 'custom-hero' || page === 'custom-enemy';
  const current = page === 'play' && !hero ? 'new' : page;
  const last = hero && data && replay(hero, data.library);
  const root = useRef<HTMLDivElement>(null);
  const fighting = current === 'play' && Boolean(hero?.combat);
  const stage = hero?.combat ? 'battle' : hero?.result ? 'result' : 'home';
  const screen = [current, stage, hero?.id, !!failed].join('.');
  const previous = useRef<string | null>(null);
  useEffect(() => {
    if (!data) return;
    if (previous.current !== null && previous.current !== screen) {
      root.current?.focus({ preventScroll: true });
      root.current?.scrollIntoView?.({ block: 'start' });
    }
    previous.current = screen;
  }, [screen, data]);

  function go(next: Page) {
    if (protection.current.writing || protection.current.generating) return;
    setError('');
    setPage(next);
    if (next === 'play') setTab('challenge');
  }
  function change(fn: (slot: Hero) => Hero, after?: () => void) {
    if (hero) apply((world) => updateHero(world, fn(hero)), after);
  }
  function start(encounter: Encounter) {
    change((slot) => startDuel(slot, encounter));
  }
  function create(card: Blueprint) {
    apply((world) => {
      const seed = crypto.getRandomValues(new Uint32Array(1))[0];
      const id = createHeroId(new Set(world.heroes.map((h) => h.id)));
      const next = enlist(world, card, id, seed);
      return updateHero(next, startDuel(activeHero(next)!, { mode: 'tutorial' }));
    }, () => go('play'));
  }
  function selectOpponent(card: Blueprint) {
    apply((world) => remember(world, card), () => {
      setOpponentId(card.id);
      go('play');
    });
  }

  return <div className="magic-background-white min-h-dvh text-(--app-text)">
    <div ref={root} tabIndex={-1} className={'mx-auto max-w-5xl scroll-mt-20 px-3 pb-24 outline-none sm:px-6 ' +
      (fighting ? 'space-y-3 pt-2 sm:space-y-4 sm:pt-4' : 'space-y-5 pt-5 sm:pt-8')}>
      <header className={'flex flex-wrap items-center justify-between gap-2 border-b border-(--app-input-border) ' + (fighting ? 'pb-2' : 'pb-4')}>
        <h1 className="flex items-center gap-2 text-xl font-bold tracking-wide sm:text-2xl">
          <BookOpen aria-hidden="true" className={'size-6 ' + accent} />角色历练
        </h1>
        <div className="flex flex-wrap items-center gap-3">
          <span className={muted + ' hidden items-center gap-1 min-[360px]:inline-flex'}>
            {saving ? <LoaderCircle aria-hidden="true" className="size-4 motion-safe:animate-spin" /> : <HardDrive aria-hidden="true" className="size-4" />}
            {!data ? '本机存档' : saving ? '保存中' : failed ? '未保存' : '本机自动保存'}
          </span>
          {data && !custom && !failed && (page === 'saves' ? null : page === 'new' && hero ?
            <Action size="sm" icon={ArrowLeft} disabled={saving} onClick={() => go('saves')}>返回存档</Action> :
            <Action size="sm" icon={ArchiveIcon} disabled={saving} onClick={() => go('saves')}>管理存档</Action>)}
        </div>
      </header>
      {data && raw && <section aria-label="旧版存档" className={panel + ' flex flex-wrap items-center justify-between gap-3'}>
        <p className={prose + ' min-w-0 flex-1 basis-64'}>已读取旧版存档。下次保存将升级为手牌版，旧客户端无法读取新进度。需要回退时，请先导出旧版备份。</p>
        <Action icon={Download} size="sm" onClick={() => {
          try { download('MahoShojo-RPG-v1.json', raw); }
          catch { setError('导出失败，请检查下载权限。'); }
        }}>导出旧版备份</Action>
      </section>}
      {error && <Feedback error>{error}</Feedback>}
      {!data && !error && <p role="status" className={prose}>正在打开本机存档…</p>}
      {(failed || (!data && error)) && <section className={panel + ' space-y-3'}>
        <h2 className="text-lg font-semibold">{failed ? '本次进度尚未确认保存' : '暂时无法读取存档'}</h2>
        <p className={prose}>{failed ? '请先导出这份进度。重新载入会丢弃内存中未保存的更改。' : '已停止写入，本机数据没有重置。'}</p>
        <div className="flex flex-wrap gap-2">
          {failed && <Action main disabled={saving} icon={RefreshCw} onClick={retry}>重试保存</Action>}
          {(failed || raw) && <Action disabled={saving} icon={Download} onClick={() => {
            try { download('MahoShojo-RPG-recovery.json', failed ? JSON.stringify(failed.data) : raw!); }
            catch { setError('导出失败，请检查下载权限。'); }
          }}>导出{failed ? '未保存进度' : '原始存档'}</Action>}
          <Action disabled={saving} icon={RefreshCw} onClick={() => {
            if (failed && !window.confirm('重新载入将丢弃内存中未保存的进度，确定继续？')) return;
            go('play');
            void reload();
          }}>重新载入</Action>
        </div>
      </section>}
      {data && <div hidden={Boolean(failed)} inert={Boolean(failed) || (custom && saving)} aria-busy={saving || generating} className={saving ? 'pointer-events-none' : undefined}>
        {current === 'new' && <NewHero library={data.library} onChoose={create} onCustom={() => go('custom-hero')} />}
        {current === 'saves' && <Archive world={data} apply={apply} download={download}
          create={() => go('new')} exit={() => go('play')} />}
        {custom && <Workshop Library={Library} SourcePanel={SourcePanel} protection={protection} library={data.library}
          target={page === 'custom-hero' ? 'hero' : 'enemy'} apply={apply} notifyBusy={setGenerating}
          exit={() => go(page === 'custom-hero' ? 'new' : 'play')} onChoose={page === 'custom-hero' ? create : selectOpponent} />}
        {current === 'play' && hero && (hero.combat ?
          hero.combat.cards
            ? <DuelView key={hero.id} hero={hero} act={plan => change(s => playCards(s, plan))} />
            : <BattleView key={hero.id} hero={hero} act={(id) => change((s) => playTurn(s, id))} /> : hero.result ?
            <BattleSummary hero={hero} changeDeck={action => change(s => prepareDeck(s, action))} retry={last ? () => start(last) : undefined}
              finish={tab => change(s => ({ ...s, result: null }), () => setTab(tab))} /> :
            <Home hero={hero} library={data.library} tab={tab} setTab={setTab} start={start}
              opponentCard={[...PRESETS, ...data.library].find((card) => card.id === opponentId)}
              onOpponent={(card) => setOpponentId(card.id)} onCustom={() => go('custom-enemy')}
              changeDeck={action => change(s => prepareDeck(s, action))}
              change={(action) => change((s) => prepare(s, action))} />)}
      </div>}
    </div>
  </div>;
}

export { RpgArtProvider, type RpgArtGeneratorProps } from './Art';
