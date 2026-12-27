import { useEffect, useRef } from 'react';

type Guard = { shouldBlock(): boolean; message: string };
const guards = new Set<Guard>();

export function useLeaveGuard(shouldBlock: () => boolean, message: string) {
  const current = useRef(shouldBlock);
  current.current = shouldBlock;
  useEffect(() => {
    const guard = { shouldBlock: () => current.current(), message };
    guards.add(guard);
    return () => { guards.delete(guard); };
  }, [message]);
}

export function canLeave() {
  for (const guard of guards) if (guard.shouldBlock() && !window.confirm(guard.message)) return false;
  return true;
}

/** 同源文档内使用内存路由，避免切换 WebView 顶层文档或让外部 URL 触及原生桥。 */
export function resolveProductPath(current: string, href: string) {
  if (!/^\/(?!\/)|^#/.test(href) || /[\\\x00-\x1f]/.test(href)) return null;
  const origin = 'https://localhost';
  const next = new URL(href, origin + current);
  return next.origin === origin ? next.pathname + next.search + next.hash : null;
}
