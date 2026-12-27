import { useCallback, useState } from 'react';
import { encyclopediaEntries, parseEncyclopediaFilter } from '@mahoshojo/ui-web/encyclopedia';
import { EncyclopediaEntryView, EncyclopediaIndexView } from '@mahoshojo/ui-web/encyclopedia-views';
import { BaseModal } from '@mahoshojo/ui-web/modal';
import { resolveProductPath } from '../platform/navigation';
import { entries } from './Home';

const source = { baseUrl: '/' };
export function supportsArticleLink(route: string, href: string) {
  const target = resolveProductPath(route, href);
  if (!target) return false;
  const path = new URL(target, 'https://localhost').pathname;
  return path === '/' || path.startsWith('/encyclopedia/') || entries.some(([url]) => url === path);
}

export default function Encyclopedia({ route, navigate }: {
  route: string;
  navigate: (href: string, options?: { replace?: boolean }) => void;
}) {
  const [external, setExternal] = useState<string>();
  const url = new URL(route, 'https://localhost');
  const resolve = useCallback((href: string) => '#' + (resolveProductPath(route, href) ?? '/encyclopedia'), [route]);
  const navigation = { onNavigate: navigate, resolveInternalHref: resolve };
  if (url.pathname === '/encyclopedia') {
    const filters = parseEncyclopediaFilter(url.search);
    return <EncyclopediaIndexView {...navigation} path="/encyclopedia"
      initialQuery={filters.query} initialCategoryId={filters.categoryId}
      subtitle={encyclopediaEntries.length + ' 篇离线条目 · 可按标题、关键词或分类查找'} />;
  }
  return <>
    <EncyclopediaEntryView {...navigation} slug={url.pathname.slice('/encyclopedia/'.length)}
      hash={url.hash} contentSource={source}
      renderInternalLink={({ href, title, className, children }) => supportsArticleLink(route, href)
        ? <a href={resolve(href)} title={title} className={className}
            onClick={event => { event.preventDefault(); navigate(href); }}>{children}</a>
        : <span>{children}<small className="text-(--app-text-muted)">（验证版暂未开放）</small></span>}
      onNavigateExternal={setExternal}
    />
    <BaseModal isOpen={Boolean(external)} title="外部链接" onClose={() => setExternal(undefined)}>
      <p className="mb-2 text-sm">应用不会自动访问站外地址。请核对后长按复制到浏览器。</p>
      <p className="rounded-lg border border-(--app-border) p-3 break-all select-text" dir="ltr">{external}</p>
    </BaseModal>
  </>;
}
