import { useEffect, useRef, useState } from 'react';
import { Download, Share2, Square, Feather, RotateCcw } from 'lucide-react';
import { Button } from '@mahoshojo/ui-web/card-library';
import { PagedText } from './PagedText';
import { useLeaveGuard } from '../platform/navigation';
import { exportFile } from '../platform/files';
import { MobileError } from '../platform/bridge';
import {
  cancelDirect, currentRequest, describeDirectError, followDirect, generateDirect, readProfile,
  type DirectProfile,
} from '../platform/direct';

export default function Writing({ navigate }: { navigate: (href: string) => void }) {
  const [prompt, setPrompt] = useState('');
  const [text, setText] = useState('');
  const [edition, setEdition] = useState(0);
  const [profile, setProfile] = useState<DirectProfile | null>();
  const [recent, setRecent] = useState<string | null>(null);
  const [mode, setMode] = useState<'reading' | 'writing' | null>(null);
  const [message, setMessage] = useState('');
  const [dirty, setDirty] = useState(false);
  const [exporting, setExporting] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const busy = mode !== null || exporting;

  useEffect(() => {
    let active = true;
    void Promise.all([readProfile(), currentRequest()])
      .then(([value, last]) => { if (active) { setProfile(value); setRecent(last); } })
      .catch(() => { if (active) setMessage('暂时无法读取连接和生成记录。'); });
    return () => { active = false; pending.current?.abort(); };
  }, []);
  useLeaveGuard(() => dirty || busy, mode === 'writing'
    ? '离开会停止本次请求，服务商可能已计费。确定离开？'
    : '本页输入和未导出的内容可能丢失。确定离开？');

  async function run(restore: boolean) {
    if (pending.current || exporting || (restore && !recent) || (!restore && (!profile || !prompt.trim()))) return;
    if (text && dirty && !window.confirm('继续会替换当前正文。确认已保存需要的内容？')) return;
    const controller = new AbortController();
    pending.current = controller;
    setMode(restore ? 'reading' : 'writing');
    setMessage('');
    let received = '';
    function append(chunk: string) {
      if (!received && chunk) setEdition(current => current + 1);
      received += chunk;
      setText(received);
      setDirty(true);
    }
    try {
      if (restore && recent) {
        await followDirect(recent, controller.signal, append);
        setMessage('已取回最近一次生成，没有发送新请求。');
      } else if (profile) {
        await generateDirect([{ role: 'user', content: prompt }], controller.signal, append, profile);
        setMessage('生成完成。');
      }
    } catch (error) {
      setMessage(describeDirectError(error) + (!received && text ? ' 下方保留上次正文。' : ''));
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setMode(null);
        void currentRequest().then(setRecent).catch(() => setRecent(null));
      }
    }
  }

  async function stop() {
    if (mode === 'reading' && recent) {
      try { await cancelDirect(recent); }
      catch (error) { setMessage(describeDirectError(error)); }
    } else pending.current?.abort();
  }

  async function output(share: boolean) {
    if (!text || exporting) return;
    setExporting(true);
    try {
      const done = await exportFile('随笔.txt', new TextEncoder().encode(text), 'text/plain', share);
      if (done && !share) setDirty(Boolean(prompt.trim()));
      setMessage(done ? (share ? '已打开系统分享，请选择接收方。' : '正文已保存。') : '已取消保存。');
    } catch (error) { setMessage(error instanceof MobileError ? error.message : '无法导出，请稍后再试。'); }
    finally { setExporting(false); }
  }

  return <div className="mx-auto w-full max-w-2xl space-y-4 px-4 py-5 pb-12">
    <div className="space-y-4 rounded-2xl border border-(--app-border) bg-(--app-surface) p-4 shadow-sm">
      <h1 className="flex items-center gap-2 text-lg font-semibold"><Feather size={20} aria-hidden />随笔</h1>
      <p className="text-sm text-(--app-text-muted)">写一段人物对白，或给故事续写一个结局。每次只发送输入框中的内容。</p>
      <Button className="h-auto min-h-11 w-full justify-start text-left wrap-anywhere" onClick={() => navigate('/settings')} disabled={busy}>
        {profile ? profile.name + ' · ' + profile.model : '前往设置模型连接'}
      </Button>
      <label className="block text-sm">创作要求
        <textarea className="mt-2 block min-h-36 w-full rounded-xl border border-(--app-border-strong) bg-(--app-surface) p-3 text-base"
          placeholder="雨后的车站，她捡起一张陌生的车票……" rows={5} disabled={busy} maxLength={180000} value={prompt}
          onChange={event => { setPrompt(event.target.value); setDirty(true); }} />
      </label>
      {mode ? <Button className="min-h-12 w-full" onClick={() => void stop()} variant="danger">
        <Square size={16} aria-hidden />停止生成
      </Button> : <Button className="min-h-12 w-full" onClick={() => void run(false)} variant="primary"
        disabled={exporting || !profile || !prompt.trim()}>{text ? '重新生成' : '开始生成'}</Button>}
      {recent && <Button className="w-full" variant="link" disabled={busy}
        onClick={() => void run(true)}><RotateCcw size={16} aria-hidden />查看最近一次生成</Button>}
      <p className="text-xs text-(--app-text-muted)">最近一次生成包含其他页面发起的直连，仅在本次应用进程内保留。新请求会替换它，请及时导出。</p>
      <p role="status" className="text-sm">{message || (mode ? '正在接收正文…' : '')}</p>
    </div>
    {text && <section aria-label="正文" className="rounded-2xl border border-(--app-border) bg-(--app-surface) p-4">
      <div className="mb-4 flex flex-wrap gap-2">
        <Button disabled={busy} onClick={() => void output(false)}><Download size={16} aria-hidden />保存正文</Button>
        <Button disabled={busy} onClick={() => void output(true)}><Share2 size={16} aria-hidden />分享</Button>
      </div>
      <PagedText key={edition} text={text} />
    </section>}
  </div>;
}
