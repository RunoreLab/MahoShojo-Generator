import { useEffect, useId, useRef, useState } from 'react';
import { ArrowLeft, BookOpen, Check, CirclePlus, Download, FolderOpen, Trash2, Upload, X } from 'lucide-react';
import { RPG_STORAGE_MAX_BYTES } from '@mahoshojo/contracts/rpg';
import { importWorld, MAX_CARDS, MAX_HEROES, parseWorld, STYLES, type Hero, type World } from '@mahoshojo/domain/rpg';
import { Action, CardName, Feedback, Title, field, inset, muted, panel, prose } from './bits';
import { createHeroId } from './heroId';
import { errorMessage, type Apply } from './useSession';

export type DownloadSave = (fileName: string, text: string) => void;

function Remove({ label, explanation, onRemove }: { label: string; explanation: string; onRemove: () => void }) {
  const [pending, setPending] = useState(false);
  if (!pending) return <Action size="sm" icon={Trash2} onClick={() => setPending(true)}>{label}</Action>;
  return <div className="flex flex-wrap items-center gap-2">
    <p className={muted}>{explanation}</p>
    <Action icon={Trash2} onClick={onRemove}>确认删除</Action>
    <Action icon={X} onClick={() => setPending(false)}>取消</Action>
  </div>;
}

function progress(hero: Hero) {
  const status = hero.combat ? '第 ' + hero.combat.round + ' 回合 · 生命 ' + hero.combat.hp
    + ' · 对手 ' + hero.combat.foe.name + '（生命 ' + hero.combat.enemyHp + '）'
    : hero.result ? '战后结算' : '休整中';
  return [hero.card.name, hero.level + ' 级', status, hero.xp + ' 经验', hero.coins + ' 金币'].join(' · ');
}

function Transfer({ world, apply, download }: { world: World; apply: Apply; download: DownloadSave }) {
  const [candidate, setCandidate] = useState<World | null>(null);
  const [copyIds, setCopyIds] = useState<string[]>([]);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const request = useRef(0);
  const previewId = useId();
  useEffect(() => () => { request.current++; }, []);
  const newHeroes = candidate?.heroes.filter((h) => !world.heroes.some((s) => s.id === h.id)) ?? [];
  const newCards = candidate?.library.filter((card) => !world.library.some((c) => c.id === card.id)) ?? [];
  // Both sides passed parseWorld, so object keys are in schema order.
  const conflicts = candidate?.heroes.flatMap((incoming) => {
    const local = world.heroes.find((h) => h.id === incoming.id);
    return local && JSON.stringify(local) !== JSON.stringify(incoming) ? [{ local, incoming }] : [];
  }) ?? [];
  const copies = conflicts.filter(({ incoming }) => copyIds.includes(incoming.id));
  const additions = newHeroes.length + copies.length;
  const overflow = additions + world.heroes.length > MAX_HEROES || newCards.length + world.library.length > MAX_CARDS;

  function confirmImport() {
    if (!candidate || overflow || (!additions && !newCards.length)) return;
    setError('');
    apply((current) => {
      const taken = new Set([...current.heroes, ...candidate.heroes].map((h) => h.id));
      const extra = copies.map(({ incoming }) => {
        const id = createHeroId(taken);
        taken.add(id);
        return { ...incoming, id };
      });
      const merged = importWorld(current, { ...candidate, heroes: [...candidate.heroes, ...extra] });
      if (new TextEncoder().encode(JSON.stringify(merged)).length > RPG_STORAGE_MAX_BYTES) {
        throw new Error('合并后的存档超过 4 MiB，请先整理存档。原进度已保留。');
      }
      return merged;
    }, () => {
      setCandidate(null);
      setNotice(copies.length ? '已另存 ' + copies.length + ' 份角色副本，位于角色列表末尾。本机原有进度已保留。' : '存档已合并，原有角色与进度已保留。');
    });
  }

  function backup() {
    setError('');
    try {
      download('MahoShojo-RPG-v' + world.rules + '.json', JSON.stringify(world));
      setNotice('已发起下载。请确认系统保存完成后再整理存档。');
    } catch { setError('无法下载存档，请检查设备的下载权限。'); }
  }
  async function preview(file?: File) {
    const key = ++request.current;
    setNotice('');
    setCandidate(null);
    setCopyIds([]);
    setError('');
    if (!file) return;
    if (file.size > RPG_STORAGE_MAX_BYTES) { setError('历练存档不能超过 4 MiB。'); return; }
    try {
      const bytes = await file.arrayBuffer();
      if (key !== request.current) return;
      let raw: string;
      try { raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
      catch { throw new Error('文件不是有效的 UTF-8 存档，原进度已保留。'); }
      setCandidate(parseWorld(raw));
    } catch (e) {
      if (key === request.current) setError(errorMessage(e, '该文件无法读取，原进度已保留。'));
    }
  }

  return <section className={panel + ' space-y-3'}>
    <Title icon={FolderOpen}>备份与迁移</Title>
    <p className={prose}>进度仅保存在这台设备上，切换账号不会切换存档。导出包含角色、牌组、借招、技能出处、方案和未结束的战斗，不含本机插图。新版进度无法交给旧客户端读取。</p>
    <Action icon={Download} onClick={backup}>导出历练存档</Action>
    <label className="block text-sm font-medium">导入历练存档 JSON
      <input aria-label="导入历练存档 JSON" type="file" accept=".json,application/json" className={field + ' mt-2'}
        onChange={(e) => { void preview(e.target.files?.[0]); e.target.value = ''; }} />
    </label>
    {candidate && <div className={inset + ' space-y-3'}>
      <h3 className="font-semibold" aria-live="polite">即将新增 {additions} 名角色和 {newCards.length} 份方案</h3>
      <p className={prose}>保留全部本机进度，跳过 {candidate.heroes.length - additions} 名角色和 {candidate.library.length - newCards.length} 份同编号方案。</p>
      {newHeroes.length > 0 && <ul className={prose + ' [overflow-wrap:anywhere]'}>{newHeroes.map((h) =>
        <li key={h.id}>{progress(h)}</li>)}</ul>}
      {conflicts.length > 0 && <fieldset className="min-w-0 space-y-3">
        <legend className="text-sm font-semibold">同一编号有不同进度</legend>
        <p className={prose}>默认跳过。勾选后将文件中的进度另存为独立角色，可随时切换。</p>
        {conflicts.map(({ local, incoming }) => (
          <label key={incoming.id} className="block min-h-11 cursor-pointer space-y-1 text-sm font-semibold [overflow-wrap:anywhere]">
            <input type="checkbox" className="mr-2 size-4 align-middle accent-(--app-accent-strong) focus-visible:outline-2 focus-visible:outline-offset-2"
              aria-label={'另存「' + incoming.card.name + '」为副本'} aria-describedby={previewId + incoming.id}
              checked={copyIds.includes(incoming.id)}
              onChange={(e) => {
                const checked = e.currentTarget.checked;
                setCopyIds((ids) => checked ? [...ids, incoming.id] : ids.filter((id) => id !== incoming.id));
              }} />
            另存「{incoming.card.name}」为副本
            <span id={previewId + incoming.id} className="block space-y-1 font-normal">
              <span className={'block ' + prose}>本机 · {progress(local)}</span>
              <span className={'block ' + prose}>文件 · {progress(incoming)}</span>
            </span>
          </label>
        ))}
      </fieldset>}
      {overflow && <Feedback error>合并后超过本机容量（{MAX_HEROES} 名角色、{MAX_CARDS} 份方案）。请取消部分副本或先备份并整理存档。</Feedback>}
      <div className="flex flex-wrap gap-2">
        <Action icon={Upload} main disabled={overflow || (!additions && !newCards.length)} onClick={confirmImport}>
          确认合并
        </Action>
        <Action icon={X} onClick={() => setCandidate(null)}>取消导入</Action>
      </div>
    </div>}
    {notice && <Feedback>{notice}</Feedback>}
    {error && <Feedback error>{error}</Feedback>}
  </section>;
}

export function Archive({ world, apply, download, create, exit }: {
  world: World; apply: Apply; download: DownloadSave; create: () => void; exit: () => void;
}) {
  return <div className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Title>本机存档 · {world.heroes.length} / {MAX_HEROES}</Title>
      <Action icon={ArrowLeft} onClick={exit}>返回历练</Action>
    </div>
    <div className="grid items-start gap-4 lg:grid-cols-2">
      <section className={panel + ' space-y-3'}>
        <Action icon={CirclePlus} main className="w-full" onClick={create} disabled={world.heroes.length >= MAX_HEROES}>培养新角色</Action>
        {world.heroes.map((h) => (
          <article key={h.id} className={inset + ' space-y-3'}>
            <CardName card={h.card} sub={h.level + ' 级 · ' + STYLES[h.card.style].name + (h.combat ? ' · 第 ' + h.combat.round + ' 回合' : '')} />
            <div className="flex flex-wrap items-center gap-2">
              <Action icon={Check} selected={world.activeId === h.id}
                onClick={() => apply((current) => current.activeId === h.id ? current : { ...current, activeId: h.id }, exit)}>
                {world.activeId === h.id ? '继续历练' : '切换角色'}
              </Action>
              <Remove label="删除角色" explanation="将永久删除此角色的等级、战绩与对局。请先导出备份。"
                onRemove={() => apply((current) => {
                  const heroes = current.heroes.filter((s) => s.id !== h.id);
                  return { ...current, heroes, activeId: current.activeId === h.id ? heroes[0]?.id ?? null : current.activeId };
                })} />
            </div>
          </article>
        ))}
      </section>
      <div className="min-w-0 space-y-4">
        <Transfer world={world} apply={apply} download={download} />
        <section className={panel + ' space-y-3'}>
          <Title icon={BookOpen}>我的方案 · {world.library.length} / {MAX_CARDS}</Title>
          <p className={prose}>自定义方案可以用来培养角色或生成本地对手。删除方案不会改变已建档的角色。</p>
          {world.library.map((card) => <article className={inset + ' space-y-2'} key={card.id}>
            <CardName card={card} sub={(card.origin === 'ai' ? 'AI 提炼' : '本地模板') + ' · ' + STYLES[card.style].name} />
            <Remove label="删除方案" explanation="删除后重新提炼可能产生费用。"
              onRemove={() => apply((current) => ({ ...current, library: current.library.filter((c) => c.id !== card.id) }))} />
          </article>)}
        </section>
      </div>
    </div>
  </div>;
}
