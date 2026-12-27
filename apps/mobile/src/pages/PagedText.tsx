import { useRef, useState } from 'react';
import { ChevronsLeft, ChevronsRight } from 'lucide-react';
import { Button } from '@mahoshojo/ui-web/card-library';

const stride = 4096;
const graphemes = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter('zh', { granularity: 'grapheme' }) : null;

// 页界由固定位置之前的一小段原文决定。逐段追加时不必重扫全文，也不重排已读页。
function boundary(text: string, page: number) {
  const end = page * stride;
  if (!end || end >= text.length) return Math.min(end, text.length);
  let sentence: number | undefined;
  for (let i = end - 1; i >= end - 256; --i) {
    if (text[i] === '\n') { sentence = i + 1; break; }
    if (!sentence && '。！？.!? '.includes(text[i])) sentence = i + 1;
  }
  // 留出额外上下文以避开组合字符、肤色和 ZWJ 表情。对超长组合序列仍限制扫描量。
  let cut = sentence ?? end;
  const start = end - 384;
  const segment = graphemes?.segment(text.slice(start, end + 2)).containing(cut - start);
  if (segment) cut = start + segment.index;
  if ((text[cut] === '\n' && text[cut - 1] === '\r') ||
    (/[\udc00-\udfff]/.test(text[cut]) && /[\ud800-\udbff]/.test(text[cut - 1]))) cut--;
  return cut;
}

export function textPage(text: string, requested: number) {
  const count = Math.max(1, Math.ceil(text.length / stride));
  const index = Math.max(0, Math.min(requested, count - 1));
  return { count, index, body: text.slice(boundary(text, index), boundary(text, index + 1)) };
}

export function PagedText({ text }: { text: string }) {
  const [page, setPage] = useState(0);
  const top = useRef<HTMLDivElement>(null);
  const { count, index, body } = textPage(text, page);
  const jump = (next: number) => {
    setPage(next);
    top.current?.focus({ preventScroll: true });
    top.current?.scrollIntoView({ block: 'start' });
  };
  const first = index === 0;
  const last = index === count - 1;
  const controls = (position: string) => count > 1 && <nav aria-label={position + '翻页'} className="space-y-2">
    <p className="text-center text-xs text-(--app-text-muted)">第 {index + 1} / {count} 页 · 导出包含全文</p>
    <div className="grid grid-cols-[auto_1fr_1fr_auto] gap-1">
      <Button size="icon" className="size-11" disabled={first} onClick={() => jump(0)}>
        <ChevronsLeft size={18} aria-hidden /><span className="sr-only">回到第一页</span>
      </Button>
      <Button className="min-h-11 px-1" disabled={first} onClick={() => jump(index - 1)}>上一页</Button>
      <Button className="min-h-11 px-1" disabled={last} onClick={() => jump(index + 1)}>下一页</Button>
      <Button size="icon" className="size-11" disabled={last} onClick={() => jump(count - 1)}>
        <ChevronsRight size={18} aria-hidden /><span className="sr-only">前往末页</span>
      </Button>
    </div>
  </nav>;

  return <div ref={top} tabIndex={-1} className="space-y-4">
    {controls('页首')}
    <p className="app-reading wrap-anywhere whitespace-pre-wrap leading-relaxed">{body}</p>
    {controls('页尾')}
  </div>;
}
