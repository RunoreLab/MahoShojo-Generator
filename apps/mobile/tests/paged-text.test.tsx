import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PagedText, textPage } from '../src/pages/PagedText';

describe('长文分页', () => {
  it('短文不增加翻页操作，外部标记只显示原文', () => {
    expect(textPage('', 7)).toEqual({ count: 1, index: 0, body: '' });
    const markup = renderToStaticMarkup(<PagedText text={'<script>foo()</script>'} />);
    expect(markup).toContain('&lt;script&gt;');
    expect(markup).not.toMatch(/<script|下一页/);
  });
  it('控制渲染量，逐页合并与原文一致', () => {
    for (const text of [
      '月🌙'.repeat(400000), '山'.repeat(1024 * 1024 * 4),
      '甲。\r\n乙！回家。\n\n'.repeat(3000), '星'.repeat(4096), '星'.repeat(4097),
    ]) {
      const { count } = textPage(text, 0);
      const pages = Array.from({ length: count }, (_, index) => textPage(text, index).body);
      expect(pages.every(page => page.length > 0 && page.length < 4600)).toBe(true);
      expect(pages.join('')).toBe(text);
      expect(textPage(text, count + 1).index).toBe(count - 1);
    }
  });
  it('跨页保留换行、代理对和组合表情，追加后保持原有页界', () => {
    for (const cluster of ['🌷', '\r\n', 'e\u0301', '👩🏽‍🚀', '🇨🇳']) {
      for (let offset = 1; offset < cluster.length; offset++) {
        const prefix = '甲'.repeat(4096 - offset);
        const text = prefix + cluster + '余篇'.repeat(3000);
        expect(textPage(text, 0).body).toBe(prefix);
        expect(textPage(text, 1).body.startsWith(cluster)).toBe(true);
        expect(textPage(text + '后续'.repeat(10000), 1).body).toBe(textPage(text, 1).body);
      }
    }
  });
  it('优先在段末换页，首屏只挂载当前页', () => {
    const intro = '风'.repeat(3900) + '\r\n';
    const text = intro + '山'.repeat(170) + '。' + '雪'.repeat(16000) + '结尾';
    expect(textPage(text, 0).body).toBe(intro);
    const markup = renderToStaticMarkup(<PagedText text={text} />);
    expect(markup).toContain('第 1 / 5 页');
    expect(markup).toContain('前往末页');
    expect(markup).not.toContain('结尾');
  });
});
