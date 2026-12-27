import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import Encyclopedia, { supportsArticleLink } from '../src/pages/Encyclopedia';
import Home, { entries } from '../src/pages/Home';

it('首页只展示独立可用入口，百科不会误导用户跳到未开放的在线功能', () => {
  const navigate = () => {};
  const home = renderToStaticMarkup(<Home navigate={navigate} />);
  const help = renderToStaticMarkup(<Encyclopedia navigate={navigate} route="/encyclopedia" />);
  expect(new Set(entries.map(([path]) => path)).size).toBe(entries.length);
  for (const [href, title] of entries) {
    expect(home).toContain(title);
    expect(supportsArticleLink('/encyclopedia', href)).toBe(true);
  }
  expect(help).toContain('篇离线条目');
  expect(help).not.toContain('href="#/ranking"');
  expect(help).not.toContain('href="#/arena"');
  for (const href of ['/me', '/ranking', '/arena', '//example.org', 'https://example.org']) {
    expect(supportsArticleLink('/encyclopedia', href)).toBe(false);
  }
  expect(supportsArticleLink('/encyclopedia/topic', '#intro')).toBe(true);
});
