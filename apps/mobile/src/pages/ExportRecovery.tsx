import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@mahoshojo/ui-web/card-library';
import { MobileError, runtime } from '../platform/bridge';
import { handlePendingExport, inspectExport, type ExportDraft } from '../platform/export-recovery';

export function ExportRecovery() {
  const [draft, setDraft] = useState<ExportDraft | null>(null);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const current = useRef(0);
  const locked = useRef(false);
  const region = useRef<HTMLElement>(null);

  const refresh = useCallback(async () => {
    const ticket = ++current.current;
    try {
      const pending = await inspectExport();
      if (current.current !== ticket) return;
      setDraft(pending);
      setFailed(false);
    } catch {
      if (current.current === ticket) setFailed(true);
    }
  }, []);

  useEffect(() => {
    if (runtime() === 'browser') return;
    const check = () => {
      if (locked.current) return;
      setMessage('');
      void refresh();
    };
    window.addEventListener('mobileexportpending', check);
    check();
    return () => {
      current.current++;
      window.removeEventListener('mobileexportpending', check);
    };
  }, [refresh]);

  useEffect(() => {
    if (draft || failed) region.current?.scrollIntoView({ block: 'nearest' });
  }, [draft, failed]);

  async function resolve(discard: boolean) {
    if (locked.current || !draft) return;
    if (discard && !window.confirm('确定丢弃这份导出暂存？如果没有其他副本，将无法找回。已保存的文件不受影响。')) return;
    locked.current = true;
    setBusy(true);
    setMessage('');
    try {
      const status = await handlePendingExport(draft, discard);
      if (status !== 'cancelled') setDraft(null);
      setMessage(status === 'discarded' ? '已丢弃导出暂存。'
        : status === 'saved' ? '已保存这份文件，请检查所选位置。' : '已取消选址，暂存仍在本机。');
    } catch (error) {
      setMessage(error instanceof MobileError ? error.message : '未能确认导出结果，请检查所选位置。');
      await refresh();
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  if (!draft && !failed && !message) return null;
  return <section ref={region} aria-label="导出恢复"
    className="mx-auto mt-3 w-[calc(100%-2rem)] max-w-2xl space-y-2 rounded-2xl border border-(--app-border-strong) bg-(--app-surface) p-4 text-sm">
    {draft && <>
      <h2 className="text-base font-semibold">有一份文件尚未确认保存</h2>
      <p className="wrap-anywhere"><bdi>{draft.name}</bdi>{!draft.unreadable && ' · ' + Math.ceil(draft.byteLength / 1024) + ' KiB'}</p>
      <p>{draft.unreadable
        ? '本机暂存无法读取。请检查原来的保存位置，再决定是否丢弃。'
        : '请先检查原来的保存位置。重新选址只保存这份文件，如备份有多份，请核对份数。'}</p>
      <div className="flex flex-wrap gap-2">
        {!draft.unreadable && <Button variant="primary" className="min-h-11" disabled={busy || failed}
          onClick={() => void resolve(false)}>重新选择位置</Button>}
        <Button variant="danger" className="min-h-11" disabled={busy || failed}
          onClick={() => void resolve(true)}>丢弃暂存</Button>
      </div>
    </>}
    {failed && <p role="alert">暂时无法检查未完成的导出。<Button variant="link" disabled={busy}
      onClick={() => void refresh()}>重新检查</Button></p>}
    {message && <p role="status">{message}{!draft && !failed &&
      <Button variant="link" onClick={() => setMessage('')}>关闭</Button>}</p>}
  </section>;
}
