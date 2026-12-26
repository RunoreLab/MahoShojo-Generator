import { describe, expect, it } from 'vitest';
import { auditJsxSource, hasNativeButtonAppearance, readStyleClassNames } from '../scripts/check-control-styles.mjs';

describe('原生控件静态样式检查', () => {
  it('识别 Tailwind 转义类和具名 CSS 类，并分别检查宿主', () => {
    const web = readStyleClassNames('.existing { color: red } .hover\\:bg-white\\/30:hover { color: red } .web-only { color: red }');
    const desktop = readStyleClassNames('.existing { color: red } .hover\\:bg-white\\/30:hover { color: red }');
    const source = `
      const label = 'download';
      const color = 'red';
      <>
        <button className="existing hover:bg-white/30">正常</button>
        <button className="existing web-only">只在 Web 有样式</button>
        <button className="random-button">未定义</button>
        <button>没有样式</button>
        <button className="">空样式</button>
        <button className={label === 'download' ? 'existing' : 'existing'}>条件</button>
        <button className={\`bg-\${color}-500 existing\`}>动态片段</button>
      </>`;
    const failures = auditJsxSource({ file: 'fixture.tsx', source, styles: [
      { host: 'web', names: web }, { host: 'desktop', names: desktop },
    ] });
    expect(failures.map((failure: { problem: string }) => failure.problem)).toEqual([
      '未定义 class web-only (desktop)',
      '未定义 class random-button (web, desktop)',
      '缺少 className / style',
      '缺少 className / style',
    ]);
  });

  it('支持文件内 styled-jsx、静态常量和有原生按钮规则的管理端', () => {
    const source = `const buttonStyle = 'local'; <><style jsx>{\`.local { color: red }\`}</style><button className={buttonStyle}>操作</button><button>管理操作</button></>`;
    expect(auditJsxSource({ file: 'fixture.tsx', source, styles: [{ host: 'admin', names: new Set() }], nativeButtonsStyled: true })).toEqual([]);
  });

  it('管理端裸按钮只有在全局按钮规则确实存在时才豁免', () => {
    expect(hasNativeButtonAppearance('button, .button { border: 1px solid black; background: white }')).toBe(true);
    expect(hasNativeButtonAppearance('button { border: 0; background: none }')).toBe(false);
    expect(hasNativeButtonAppearance('@media (min-width: 30px) { button { border: 1px solid; background: white } }')).toBe(false);
  });

});
