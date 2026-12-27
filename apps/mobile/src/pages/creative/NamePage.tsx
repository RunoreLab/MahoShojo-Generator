import { useState } from 'react';
import { Download, Flower2, Heart, Shuffle } from 'lucide-react';
import { getRandomFlowersArray, type Flower } from '@mahoshojo/domain/flowers';
import { Button } from '@mahoshojo/ui-web/card-library';
import { buildSafeFileName } from '@mahoshojo/ui-web/client';
import { useLeaveGuard } from '../../platform/navigation';
import type { CreativePageProps } from './ports';

// 词库里有同名异义的条目。每批只展示其中一种释义，换批优先避开已选及刚浏览过的花名。
export function drawFlowers(avoid: readonly Flower[] = []) {
  const names = new Set(avoid.map(flower => flower.name));
  const pool = new Map(getRandomFlowersArray(Infinity).map(flower => [flower.name, flower]));
  const all = [...pool.values()];
  const fresh = all.filter(flower => !names.has(flower.name));
  return fresh.length >= 6 ? fresh.slice(0, 6) : [...fresh, ...all.filter(flower => names.has(flower.name))].slice(0, 6);
}

export function flowerListJson(flowers: readonly Flower[]) {
  return JSON.stringify({ flowers: flowers.map(({ name, meaning }) => ({ name, meaning })) }, null, 2);
}

export default function NamePage({ download }: CreativePageProps) {
  const [batch, setBatch] = useState(() => drawFlowers());
  const [selected, setSelected] = useState<Flower[]>([]);
  const [saved, setSaved] = useState<Flower[]>();
  const list = selected.length ? selected : batch;
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useLeaveGuard(() => (selected.length > 0 && saved !== selected) || busy, '已选花名只保留在本页，请先确认文件已保存。确定离开？');

  async function exportFlowers() {
    setError('');
    setBusy(true);
    try {
      await download(buildSafeFileName('花名灵感', 'json'), flowerListJson(list), 'application/json');
      setSaved(list);
    } catch {
      setError('未完成导出，选择已保留，可再次尝试。');
    } finally { setBusy(false); }
  }

  return <div className="magic-background-white">
    <div className="container"><div className="card space-y-5">
      <h1 className="title flex items-center justify-center gap-2"><Flower2 aria-hidden />花名灵感</h1>
      <p className="subtitle text-center">从内置花名库挑选角色代号。点选喜欢的花，换一批时会保留。全程离线，不生成 AI 人设。</p>
      <ul className="grid grid-cols-2 gap-3">
        {batch.map(flower => {
          const active = selected.some(item => item.name === flower.name);
          return <li key={flower.name}>
            <Button className="h-full w-full flex-col break-words px-2 py-4" variant={active ? 'primary' : 'secondary'}
              disabled={busy} aria-pressed={active}
              onClick={() => setSelected(active ? selected.filter(item => item.name !== flower.name) : [...selected, flower])}>
              <span className="inline-flex items-center gap-2 text-base font-semibold">
                <Heart size={16} fill={active ? 'currentColor' : 'none'} aria-hidden />{flower.name}
              </span>
              <span className="text-xs">{flower.meaning}</span>
            </Button>
          </li>;
        })}
      </ul>
      {selected.length > 0 && <section aria-label="已选花名" className="space-y-2">
        <h2 className="font-semibold">已选 {selected.length} 个，点按移除</h2>
        <div className="flex flex-wrap gap-2">{selected.map(flower =>
          <Button key={flower.name} aria-label={'移除' + flower.name} disabled={busy}
            onClick={() => setSelected(selected.filter(item => item.name !== flower.name))}>{flower.name} ×</Button>)}</div>
      </section>}
      <div className="flex flex-wrap justify-center gap-3">
        <Button disabled={busy} onClick={() => { setBatch(drawFlowers([...selected, ...batch])); setError(''); }}><Shuffle size={16} aria-hidden />换一批</Button>
        <Button disabled={busy} variant="primary" onClick={() => void exportFlowers()}>
          <Download size={16} aria-hidden />{selected.length ? '导出已选花名' : '导出本批花名'}
        </Button>
      </div>
      {!busy && !error && saved === list && <p role="status">花名已导出。</p>}
      {error && <p role="alert">{error}</p>}
    </div></div>
  </div>;
}
