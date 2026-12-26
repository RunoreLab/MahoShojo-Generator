import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, BookOpen, Check, CirclePlus, Download, FolderOpen, Trash2, Upload, X } from 'lucide-react';
import { RPG_STORAGE_MAX_BYTES } from '@mahoshojo/contracts/rpg';
import { importWorld, MAX_CARDS, MAX_HEROES, parseWorld, STYLES, type World } from '@mahoshojo/domain/rpg';
import { Action, CardName, Feedback, Title, field, inset, muted, panel, prose } from './bits';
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

function Transfer({ world, apply, download }: { world: World; apply: Apply; download: DownloadSave }) {
  const [candidate, setCandidate] = useState<World | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const request = useRef(0);
  useEffect(() => () => { request.current++; }, []);
  const newHeroes = candidate?.heroes.filter((h) => !world.heroes.some((s) => s.id === h.id)) ?? [];
  const newCards = candidate?.library.filter((card) => !world.library.some((c) => c.id === card.id)) ?? [];
  const overflow = newHeroes.length + world.heroes.length > MAX_HEROES || newCards.length + world.library.length > MAX_CARDS;

  function backup() {
    setError('');
    try {
      download('MahoShojo-RPG-v1.json', JSON.stringify(world));
      setNotice('已发起下载。请确认系统保存完成后再整理存档。');
    } catch { setError('无法下载存档，请检查设备的下载权限。'); }
  }
  async function preview(file?: File) {
    const key = ++request.current;
    setNotice('');
    setCandidate(null);
    setError('');
    if (!file) return;
    if (file.size > RPG_STORAGE_MAX_BYTES) { setError('历练存档不能超过 4 MiB。'); return; }
    try {
      const raw = await file.text();
      if (key === request.current) setCandidate(parseWorld(raw));
    } catch (e) {
      if (key === request.current) setError(errorMessage(e, '该文件无法读取，原进度已保留。'));
    }
  }

  return <section className={panel + ' space-y-3'}>
    <Title icon={FolderOpen}>备份与迁移</Title>
    <p className={prose}>进度仅保存在这台设备上，切换账号不会切换存档。导出包含全部历练角色、技能出处、方案和未结束的战斗。请妥善保管。</p>
    <Action icon={Download} onClick={backup}>导出历练存档</Action>
    <label className="block text-sm font-medium">导入历练存档 JSON
      <input aria-label="导入历练存档 JSON" type="file" accept=".json,application/json" className={field + ' mt-2'}
        onChange={(e) => { void preview(e.target.files?.[0]); e.target.value = ''; }} />
    </label>
    {candidate && <div className={inset + ' space-y-3'}>
      <h3 className="font-semibold">即将新增 {newHeroes.length} 名角色和 {newCards.length} 份方案</h3>
      <p className={prose}>相同编号保留本机进度，跳过 {candidate.heroes.length - newHeroes.length} 名角色和 {candidate.library.length - newCards.length} 份方案。</p>
      {newHeroes.length > 0 && <ul className={prose}>{newHeroes.map((h) => <li key={h.id}>
        {h.card.name} · {h.level} 级{h.combat && ' · 对战中'}
      </li>)}</ul>}
      {overflow && <Feedback error>合并后超过本机容量。请先备份并整理存档。</Feedback>}
      <div className="flex flex-wrap gap-2">
        <Action icon={Upload} main disabled={overflow || !newHeroes.length && !newCards.length} onClick={() =>
          apply((current) => importWorld(current, candidate), () => { setCandidate(null); setNotice('存档已合并，原有角色与进度已保留。'); })}>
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
