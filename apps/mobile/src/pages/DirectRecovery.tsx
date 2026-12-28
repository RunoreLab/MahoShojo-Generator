import { useEffect, useState } from 'react';
import { Button } from '@mahoshojo/ui-web/card-library';
import { runtime } from '../platform/bridge';
import { acknowledgePendingDirect, pendingDirectCount } from '../platform/direct';

// 只读设备上的派发标记。网络中断、进程回收或回复丢失都不能据此判断是否已经计费。
export function DirectRecovery() {
  const [count, setCount] = useState(0);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (runtime() === 'browser') return;
    let live = true;
    void pendingDirectCount().then(value => {
      if (live) {
        setCount(value);
        setFailed(false);
        setBusy(false);
      }
    }).catch(() => {
      if (live) {
        setFailed(true);
        setBusy(false);
      }
    });
    return () => { live = false; };
  }, [attempt]);

  async function acknowledge() {
    if (busy || count < 1) return;
    setBusy(true);
    try {
      await acknowledgePendingDirect(count);
      setCount(0);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  if (!count && !failed) return null;
  return <section aria-label="直连结果提醒" role="status"
    className="mx-auto mt-3 w-[calc(100%-2rem)] max-w-2xl space-y-2 rounded-2xl border border-(--app-border-strong) bg-(--app-surface) p-4 text-sm">
    {failed ? <>
      <p>暂时无法核对上次直连的结果。若曾中断，请先到服务商处检查，再决定是否重新生成。</p>
      <Button className="min-h-11" disabled={busy} onClick={() => {
        setBusy(true);
        setAttempt(value => value + 1);
      }}>重新检查</Button>
    </> : <>
      <h2 className="text-base font-semibold">有 {count} 次直连未确认结果</h2>
      <p>应用没有重发请求。服务商可能仍在处理或已计费，请先核对服务商记录。若曾勾选保留草稿，可在「随笔」取回已保存的部分。</p>
      <Button className="min-h-11" disabled={busy} onClick={() => void acknowledge()}>我知道了</Button>
    </>}
  </section>;
}
