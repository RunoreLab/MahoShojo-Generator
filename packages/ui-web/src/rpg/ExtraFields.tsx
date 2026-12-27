import { useState } from 'react';
import { ListPlus, Plus, Search } from 'lucide-react';
import { Action, field, inset, muted, prose, summary } from './bits';

type Props = {
  fields: string[];
  recommendedCount: number;
  text: string;
  disabled: boolean;
  onChange: (text: string) => void;
};

export function ExtraFields({ fields, recommendedCount, text, disabled, onChange }: Props) {
  const [open, setOpen] = useState(!text);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(8);
  if (!fields.length) return null;
  const filter = query.trim().toLowerCase();
  const matches = fields.filter((line) => line.toLowerCase().includes(filter));
  const available = 6000 - text.length;
  const prefix = text && !text.endsWith('\n') ? '\n' : '';
  const batch = filter ? matches : fields.slice(0, recommendedCount);
  const pending = batch.filter((line) => !text.includes(line));
  const selected: string[] = [];
  let remaining = available - prefix.length;
  for (const line of pending) {
    if (line.length > remaining) continue;
    selected.push(line);
    remaining -= line.length + 1;
  }

  return <details className={inset} open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary className={summary}>自定义设定 · {fields.length} 条可选</summary>
    <div className="space-y-3">
      <p className={prose}>这些内容只在本机显示。推荐项按字段名选取核心设定、能力与限制。其余内容可逐条加入或搜索后批量加入。发送前请核对摘录。</p>
      <label className="relative block">
        <Search className="pointer-events-none absolute left-3 top-3 size-5 text-(--app-text-subtle)" aria-hidden />
        <input type="search" className={field + ' pl-10'} aria-label="搜索自定义设定" placeholder="搜索能力、代价或字段名"
          value={query} onChange={(event) => { setQuery(event.target.value); setLimit(8); }} />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        {batch.length > 0 && <Action icon={ListPlus} disabled={disabled || !selected.length}
          onClick={() => onChange(text + prefix + selected.join('\n'))}>
          {filter ? '加入匹配项' : '加入推荐项'} · {selected.length} 条
        </Action>}
        <span className={muted} role="status">找到 {matches.length} 条，摘录还可写 {available} 字</span>
      </div>
      {pending.length > selected.length && <p className={muted}>仅加入能完整放下的条目。可先缩短上方摘录，或复制需要的片段。</p>}
      <ul className="max-h-80 space-y-3 overflow-y-auto">
        {matches.slice(0, limit).map((line, index) => {
          const added = text.includes(line);
          const fits = line.length + prefix.length <= available;
          return <li key={index} className="space-y-1 border-t border-(--app-border-strong) pt-2">
            <p className={prose + ' whitespace-pre-wrap'}>{line}</p>
            <Action icon={Plus} disabled={disabled || added || !fits}
              onClick={() => onChange(text + prefix + line)}>
              {added ? '已加入' : fits ? '加入摘录' : '空间不足'}
            </Action>
          </li>;
        })}
      </ul>
      {limit < matches.length && <Action icon={Plus} onClick={() => setLimit(limit + 20)}>显示更多设定</Action>}
    </div>
  </details>;
}
