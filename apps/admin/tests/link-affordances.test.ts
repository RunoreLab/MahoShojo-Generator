import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

const source = (path: string) => readFile(new URL(path, import.meta.url), 'utf8');

describe('管理端链接提示', () => {
  it('AI 作业跳转显示下划线链接并提供焦点环', async () => {
    const [panel, css] = await Promise.all([
      source('../src/client/ai-review-panel.tsx'),
      source('../src/client/app.css'),
    ]);

    expect(panel).toContain('className="admin-text-link"');
    expect(css).toMatch(/\.admin-text-link\s*\{[^}]*color:\s*#244d3c[^}]*text-decoration:\s*underline/s);
    expect(css).toMatch(/\.admin-text-link:focus-visible\s*\{[^}]*outline:/s);
  });

  it('深色侧栏退出链接使用浅色下划线与焦点环', async () => {
    const [app, css] = await Promise.all([
      source('../src/client/app.tsx'),
      source('../src/client/app.css'),
    ]);

    expect(app).toContain('className="admin-sidebar-link" href="/cdn-cgi/access/logout"');
    expect(css).toMatch(/\.admin-sidebar-link\s*\{[^}]*color:\s*#e3ece5[^}]*text-decoration:\s*underline/s);
    expect(css).toMatch(/\.admin-sidebar-link:focus-visible\s*\{[^}]*outline:/s);
  });
});
