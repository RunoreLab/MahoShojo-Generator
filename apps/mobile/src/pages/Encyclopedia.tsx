import { useCallback } from 'react';
import { encyclopediaEntries, parseEncyclopediaFilter } from '@mahoshojo/ui-web/encyclopedia';
import { EncyclopediaEntryView, EncyclopediaHeaderLinks, EncyclopediaIndexView } from '@mahoshojo/ui-web/encyclopedia-views';
import { resolveProductPath } from '../platform/navigation';

const source = { baseUrl: '/' };
export default function Encyclopedia({ route, navigate }: {
  route: string;
  navigate: (href: string, options?: { replace?: boolean }) => void;
}) {
  const url = new URL(route, 'https://localhost');
  const resolve = useCallback((href: string) => '#' + (resolveProductPath(route, href) ?? '/encyclopedia'), [route]);
  const navigation = { onNavigate: navigate, resolveInternalHref: resolve };
  const headerLinks = <EncyclopediaHeaderLinks {...navigation} />;
  if (url.pathname === '/encyclopedia') {
    const filters = parseEncyclopediaFilter(url.search);
    return <EncyclopediaIndexView {...navigation} headerLinks={headerLinks} path="/encyclopedia"
      initialQuery={filters.query} initialCategoryId={filters.categoryId}
      subtitle={encyclopediaEntries.length + ' 篇离线条目 · 可按标题、关键词或分类查找'} />;
  }
  return <EncyclopediaEntryView {...navigation} headerLinks={headerLinks}
    slug={url.pathname.slice('/encyclopedia/'.length)}
    hash={url.hash} contentSource={source}
    onNavigateExternal={(href) => window.alert('离线百科不会自动访问外部地址。可复制以下链接到浏览器打开。\n' + href)}
  />;
}
