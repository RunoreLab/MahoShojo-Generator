import { Component, useState, type ReactNode } from 'react';
import { Button } from '@mahoshojo/ui-web/card-library';
import { DENY_EXTERNAL_MEDIA, MarkdownBlock } from '@mahoshojo/ui-web/markdown';
import { remarkBattleTable } from '@mahoshojo/ui-web/arena-report-text';
import type { BattleReport } from './report';

// 在共享 Markdown 解析完成后将所有链接（包括相对路径、锚点与脚注）降为文字。
// 即使链接指向同源，也不能让模型生成的内容触发 WebView 导航。
function inertLinks() {
  return (root: unknown) => {
    const pending = [root];
    while (pending.length) {
      const node = pending.pop();
      if (!node || typeof node !== 'object') continue;
      if ('tagName' in node && node.tagName === 'a') Object.assign(node, { tagName: 'span', properties: {} });
      if ('children' in node && Array.isArray(node.children)) {
        for (const child of node.children) pending.push(child);
      }
    }
  };
}

function PlainText({ text }: { text: string }) {
  return <p className="whitespace-pre-wrap break-words leading-7">{text}</p>;
}

class ReaderFallback extends Component<{ children: ReactNode; text: string }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <PlainText text={this.props.text} /> : this.props.children; }
}

export function BattleReader({ report, disabled, onDownload }: {
  report: BattleReport;
  disabled: boolean;
  onDownload: (format: 'txt' | 'json') => void;
}) {
  const body = report.article.body;
  const [plain, setPlain] = useState(false);
  const long = body.length > 64 * 1024;
  return <article aria-label="战报阅读" className="battle-lite-panel mt-5 min-w-0 space-y-4 rounded-2xl p-4 break-words">
    <p className="text-sm font-semibold">{report.completion === 'partial' ? '未完成的战报片段'
      : report.completion === 'imported' ? '本地战报 · 只读' : '普通战报 · 不计排名'}</p>
    {report.participants.length > 0 && <p className="text-sm">{report.participants.join(' · ')}</p>}
    <div className="flex flex-wrap gap-2">
      <Button disabled={disabled} onClick={() => onDownload('txt')}>导出正文 TXT</Button>
      <Button disabled={disabled} onClick={() => onDownload('json')}>导出战报 JSON</Button>
      {!long && <Button aria-pressed={plain} onClick={() => setPlain(!plain)}>{plain ? '排版阅读' : '查看纯文本'}</Button>}
    </div>
    {long && <p className="text-sm">长篇战报使用纯文本显示。</p>}
    {plain || long ? <PlainText text={body} /> : <ReaderFallback text={body}>
      <MarkdownBlock content={body} mode="article" externalMediaPolicy={DENY_EXTERNAL_MEDIA}
        renderInternalLink={({ children }) => <span>{children}</span>}
        renderExternalLink={({ children }) => <span>{children}</span>}
        remarkPlugins={[remarkBattleTable]} rehypePlugins={[inertLinks]} />
    </ReaderFallback>}
  </article>;
}
