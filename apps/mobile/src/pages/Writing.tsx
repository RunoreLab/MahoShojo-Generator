import { useEffect, useRef, useState } from 'react';
import { Download, Share2, Square, Feather, RotateCcw } from 'lucide-react';
import { Button } from '@mahoshojo/ui-web/card-library';
import { PagedText } from './PagedText';
import { useLeaveGuard } from '../platform/navigation';
import { exportFile } from '../platform/files';
import { MobileError, runtime } from '../platform/bridge';
import {
  discardWritingDraft, inspectWritingDraft, readWritingDraft, type WritingDraft,
} from '../platform/writing-draft';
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
  const [waitNotice, setWaitNotice] = useState('');
  // 重试时保留原文直到首段到达。不能从屏幕上已有的正文推断本次进度。
  const [hasReceived, setHasReceived] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [exporting, setExporting] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const [draft, setDraft] = useState<WritingDraft | null>(null);
  const [keep, setKeep] = useState(false);
  const [draftState, setDraftState] = useState<'checking' | 'ready' | 'handling' | 'failed'>(
    runtime() === 'browser' ? 'ready' : 'checking',
  );
  const draftAttempt = useRef(0);
  const busy = mode !== null || exporting || draftState === 'checking' || draftState === 'handling';

  async function refreshDraft() {
    if (runtime() === 'browser') return;
    const id = ++draftAttempt.current;
    setDraftState('checking');
    try {
      const value = await inspectWritingDraft();
      if (id === draftAttempt.current) {
        setDraft(value);
        setDraftState('ready');
      }
    } catch {
      if (id === draftAttempt.current) setDraftState('failed');
    }
  }

  async function handleDraft(discard: boolean) {
    if (!draft || busy || draft.active || draftState !== 'ready') return;
    if (discard && !window.confirm('删除本机随笔草稿？未导出的副本将无法找回，已经导出的文件不受影响。')) return;
    if (!discard && (text || prompt) && !window.confirm('取回草稿将替换本页的输入和正文。确定已保存需要的内容？')) return;
    setDraftState('handling');
    setMessage('');
    try {
      if (discard) {
        await discardWritingDraft(draft);
        setDraft(null);
        setMessage('已删除本机草稿。');
      } else {
        const content = await readWritingDraft(draft);
        setPrompt(content.prompt);
        setText(content.text);
        setEdition(value => value + 1);
        setDirty(true);
        setMessage(draft.complete ? '已取回输入和完整正文，没有发送新请求。'
          : '已取回输入和保存下来的片段，正文可能不完整。没有发送新请求。');
      }
      setKeep(false);
      setDraftState('ready');
    } catch (error) {
      setMessage(error instanceof MobileError ? error.message : '无法确认草稿状态，请重新检查。');
      await refreshDraft();
    }
  }

  useEffect(() => {
    let active = true;
    void refreshDraft();
    void Promise.all([readProfile(), currentRequest()])
      .then(([value, last]) => { if (active) { setProfile(value); setRecent(last); } })
      .catch(() => { if (active) setMessage('暂时无法读取连接和生成记录。'); });
    return () => { active = false; draftAttempt.current++; pending.current?.abort(); };
  }, []);
  useLeaveGuard(() => dirty || exporting || mode !== null || draftState === 'handling', mode === 'writing'
    ? '离开会停止本次请求，服务商可能已计费。确定离开？'
    : '本页输入和未导出的内容可能丢失。确定离开？');

  async function run(restore: boolean) {
    if (pending.current || busy || (restore && !recent) || (!restore && (!profile || !prompt.trim()))) return;
    if (!restore && keep && (draftState !== 'ready' || draft)) return;
    if (text && dirty && !window.confirm('继续会替换当前正文。确认已保存需要的内容？')) return;
    const controller = new AbortController();
    pending.current = controller;
    setMode(restore ? 'reading' : 'writing');
    setHasReceived(false);
    setMessage('');
    let received = '';
    function append(chunk: string) {
      if (!received && chunk) {
        setHasReceived(true);
        setEdition(current => current + 1);
      }
      received += chunk;
      setText(received);
      setDirty(true);
    }
    try {
      if (restore && recent) {
        await followDirect(recent, controller.signal, append, setWaitNotice);
        setMessage('已取回最近一次生成，没有发送新请求。');
      } else if (profile) {
        await generateDirect([{ role: 'user', content: prompt }], controller.signal, append, profile,
          { onWait: setWaitNotice, ...(keep ? { keepWritingDraft: true } : {}) });
        setMessage('生成完成。');
      }
    } catch (error) {
      setMessage(describeDirectError(error) + (!received && text ? ' 下方保留上次正文。' : ''));
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setMode(null);
        setKeep(false);
        void refreshDraft();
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

  let status = message;
  if (mode && !status) {
    const waiting = mode === 'reading' ? '正在读取最近一次生成…' : '等待模型回复…';
    status = waitNotice || (hasReceived ? '正在接收正文…' : waiting);
    if (!hasReceived && text) status += ' 下方暂时显示上次正文。';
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
          placeholder="雨后的车站，她捡起一张陌生的车票……" rows={5} disabled={mode !== null || exporting || draftState === 'handling'} maxLength={180000} value={prompt}
          onChange={event => { setPrompt(event.target.value); setDirty(true); }} />
      </label>
      {runtime() !== 'browser' && (draftState === 'failed'
        ? <p role="alert" className="text-sm">暂时无法检查本机草稿。
          <Button variant="link" disabled={busy} onClick={() => void refreshDraft()}>重新检查</Button>
        </p>
        : draft ? <section aria-label="本机随笔草稿" className="space-y-2 rounded-xl border border-(--app-border) p-3 text-sm">
          <h2 className="font-semibold">有一份本机草稿</h2>
          <p>{draft.active ? '正在记录片段，可在下方查看最近一次生成或停止请求。'
            : draft.complete ? '包含创作要求和完整正文。' : draft.units ? '包含创作要求和部分正文，内容可能不完整。' : '只保留了创作要求。'}</p>
          {draft.saveFailed && <p role="alert">草稿写入中断，请及时导出本次正文。</p>}
          <p className="text-xs text-(--app-text-muted)">新生成不会覆盖这份草稿。取回不发送请求，删除后可保留另一份。</p>
          <div className="flex flex-wrap gap-2">
            {draft.active ? <Button className="min-h-11" disabled={busy} onClick={() => void refreshDraft()}>重新检查</Button>
              : <>
                <Button className="min-h-11" disabled={busy} onClick={() => void handleDraft(false)}>取回草稿</Button>
                <Button className="min-h-11" variant="danger" disabled={busy} onClick={() => void handleDraft(true)}>删除草稿</Button>
              </>}
          </div>
        </section> : <label className="flex min-h-11 items-start gap-3 py-1 text-sm">
          <input type="checkbox" className="mt-0.5 size-5 shrink-0" checked={keep} disabled={busy}
            onChange={event => setKeep(event.target.checked)} />
          <span>为这次随笔保留本机草稿
            <span className="mt-1 block text-xs text-(--app-text-muted)">确认发送后保存输入和收到的片段。突然中断可能丢失末段，卸载会删除草稿。</span>
          </span>
        </label>)}
      {mode ? <Button className="min-h-12 w-full" onClick={() => void stop()} variant="danger">
        <Square size={16} aria-hidden />停止生成
      </Button> : <Button className="min-h-12 w-full" onClick={() => void run(false)} variant="primary"
        disabled={busy || !profile || !prompt.trim()}>{text ? '重新生成' : '开始生成'}</Button>}
      {recent && <Button className="w-full" variant="link" disabled={busy}
        onClick={() => void run(true)}><RotateCcw size={16} aria-hidden />查看最近一次生成</Button>}
      <p className="text-xs text-(--app-text-muted)">最近一次生成也可能来自其他页面。新请求或退出应用进程会清除这份记录，单独保留的草稿不受影响。</p>
      <p role="status" className="text-sm">{status}</p>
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
