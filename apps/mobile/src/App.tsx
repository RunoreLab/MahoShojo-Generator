import { Component, lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, House, Library, Settings as SettingsIcon } from 'lucide-react';
import { AppShell } from '@mahoshojo/ui-web/shell';
import { useColorModePreference } from '@mahoshojo/ui-web/color-mode';
import { useMotionPreference, useReadingPreferences } from '@mahoshojo/ui-web/device-preferences';
import { mobile, runtime } from './platform/bridge';
import { canLeave, resolveProductPath } from './platform/navigation';
import { download, downloadBytes } from './platform/files';
import Home, { entries } from './pages/Home';
import { DirectRecovery } from './pages/DirectRecovery';
import { ExportRecovery } from './pages/ExportRecovery';

const Settings = lazy(() => import('./pages/Settings'));
const Encyclopedia = lazy(() => import('./pages/Encyclopedia'));
const LocalLibrary = lazy(() => import('./pages/LocalLibrary'));
const Writing = lazy(() => import('./pages/Writing'));
const Rpg = lazy(() => import('./pages/RpgPage'));
const Free = lazy(() => import('./pages/FreeGeneratorPage'));
const Battle = lazy(() => import('./pages/BattlePage'));
const creative = {
  '/name': lazy(() => import('./pages/creative/NamePage')),
  '/character-party': lazy(() => import('./pages/creative/PartyPage')),
  '/questionnaire-editor': lazy(() => import('./pages/creative/QuestionnaireEditorPage')),
  '/tavern': lazy(() => import('./pages/creative/TavernPage')),
  '/card-forge': lazy(() => import('./pages/creative/CardForgePage')),
};

type Navigate = (href: string, options?: { replace?: boolean }) => void;
type Visit = { route: string; y: number };

function Page({ route, path, navigate }: { route: string; path: string; navigate: Navigate }) {
  if (path === '/') return <Home navigate={navigate} />;
  if (path === '/settings') return <Settings navigate={navigate} />;
  if (path === '/local-library') return <LocalLibrary />;
  if (path === '/writing') return <Writing navigate={navigate} />;
  if (path === '/free') return <Free navigate={navigate} />;
  if (path === '/battle') return <Battle navigate={navigate} />;
  if (path === '/rpg') return <Rpg navigate={navigate} />;
  if (path === '/encyclopedia' || path.startsWith('/encyclopedia/')) return <Encyclopedia route={route} navigate={navigate} />;
  if (Object.hasOwn(creative, path)) {
    const Tool = creative[path as keyof typeof creative];
    return <Tool download={download} downloadBytes={downloadBytes} />;
  }
  return <p className="p-6 text-center">此功能尚未接入 Android 验证版。</p>;
}

class PageBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (!this.state.failed) return this.props.children;
    return <p role="alert" className="p-6">页面未能正常打开。请返回首页重试，进行中的请求可在随笔中查看。</p>;
  }
}

const button = 'inline-flex size-12 shrink-0 items-center justify-center rounded-xl text-(--app-accent-strong) active:bg-(--app-border-strong)';

function headerTitle(path: string) {
  if (path.startsWith('/encyclopedia/')) return '百科条目';
  return entries.find(([url]) => url === path)?.[1] ?? '魔法少女生成器';
}

export default function App() {
  useColorModePreference();
  useMotionPreference();
  useReadingPreferences();
  // 根节点反映实际生效的外观，包括设置页变更和跟随系统的切换。
  useEffect(() => {
    if (runtime() === 'browser') return;
    const root = document.documentElement;
    let last: string | undefined;
    const sync = () => {
      const mode = root.dataset.colorMode;
      if ((mode !== 'light' && mode !== 'dark') || mode === last) return;
      last = mode;
      void mobile('barTheme', { dark: mode === 'dark' }).catch(() => { last = undefined; });
    };
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ['data-color-mode'] });
    sync();
    return () => observer.disconnect();
  }, []);
  const history = useRef<Visit[]>([{ route: '/', y: 0 }]);
  const [route, setRoute] = useState('/');
  const path = new URL(route, 'https://localhost').pathname;
  const title = headerTitle(path);
  const navigate = useCallback<Navigate>((href, options) => {
    const stack = history.current;
    const current = stack[stack.length - 1];
    const target = resolveProductPath(current.route, href);
    if (!target || current.route === target || !canLeave()) return;
    current.y = window.scrollY;
    if (target === '/') stack.length = 0;
    else if (options?.replace) stack.pop();
    if (stack.length >= 50) stack.splice(1, 1);
    stack.push({ route: target, y: 0 });
    setRoute(target);
  }, []);

  const back = useCallback(() => {
    const stack = history.current;
    if (stack.length <= 1) return false;
    if (canLeave()) {
      stack.pop();
      setRoute(stack[stack.length - 1].route);
    }
    return true;
  }, []);

  useEffect(() => {
    document.title = title;
    const stack = history.current;
    const y = stack[stack.length - 1].y;
    window.scrollTo(0, y);
  }, [path, title]);

  useEffect(() => {
    function key(event: Event) {
      const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      if (!document.dispatchEvent(escape) || document.querySelector('[role="dialog"][aria-modal="true"]') || back()) {
        event.preventDefault();
      }
    }
    const receive = (initial = false) => {
      if (runtime() === 'browser') return;
      void mobile('takeLink').then(({ path }) => {
        if (typeof path === 'string' && ['/local-library', '/rpg', '/encyclopedia', '/name'].includes(path)) navigate(path);
        // 只在普通启动首页渲染且事件已绑定后通知 Android 计时。深链目标另有加载时间。
        if (initial && path === null) requestAnimationFrame(() => {
          requestAnimationFrame(() => { void mobile('homeReady').catch(() => {}); });
        });
      }).catch(() => { /* 无法取得深链时留在原页。 */ });
    };
    window.addEventListener('mobileback', key);
    const onLink = () => receive();
    window.addEventListener('mobilelink', onLink);
    receive(true);
    return () => {
      window.removeEventListener('mobileback', key);
      window.removeEventListener('mobilelink', onLink);
    };
  }, [back, navigate]);

  const header = path === '/' ? undefined : (
    <header className="sticky top-0 z-20 border-b border-(--app-border) bg-(--app-surface-strong)">
      <div className="mx-auto flex min-h-14 w-full max-w-3xl items-center gap-1 px-1">
        <button type="button" onClick={back} aria-label="返回" className={button}><ArrowLeft size={22} /></button>
        <span className="flex-1 truncate text-base font-semibold" aria-live="polite">{title}</span>
        {path !== '/local-library' && <button type="button" onClick={() => navigate('/local-library')} aria-label="本地卡库" className={button}>
          <Library size={20} />
        </button>}
        {path !== '/settings' && <button type="button" onClick={() => navigate('/settings')} aria-label="设置" className={button}>
          <SettingsIcon size={20} />
        </button>}
        <button type="button" onClick={() => navigate('/')} aria-label="首页" className={button}><House size={21} /></button>
      </div>
    </header>
  );

  return <AppShell brand={null} topBar={header} bleedContent>
    <ExportRecovery />
    <DirectRecovery />
    <PageBoundary key={path}>
      <Suspense fallback={<p role="status" className="p-8 text-center">正在打开…</p>}>
        <Page route={route} path={path} navigate={navigate} />
      </Suspense>
    </PageBoundary>
  </AppShell>;
}
