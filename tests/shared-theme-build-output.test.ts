/**
 * 共源主题与共享控件样式真的进入两端 production 产物。
 *
 * ## 这条测试守的是什么
 *
 * Tailwind v4 的自动源探测只看样式表所在目录并向下走，`packages/ui-web` 因此对两个 app 都不可见。
 * 缺了共享样式表里的 `@source`，后果**不是报错**：页面结构、文案、可访问标签全都在，唯独没有任何样式，
 * 而且构建成功。这类失败只有对着真实产物断言才抓得住——`DESK-PROD-009` 要求「共享资源通过受控的构建
 * 输入进入两个产物」，本测试就是那句话的执行形式。
 *
 * ## 为什么放在仓库根而不是 `packages/ui-web/tests`
 *
 * 它读的是 `apps/web` 与 `apps/desktop` 的样式表，验的是**仓库**的性质而不是某个包的性质。放进包里会
 * 让 `ui-web` 的测试去读 app 目录，那既是越界的依赖方向，也会让 `MONO-005-SHARED-UI-RUNTIME`
 * （共享 UI 不得导入 Node builtin）立刻命中它自己。跨 app 的集成测试在本仓库本来就有固定位置：
 * 根 `tests/`。
 *
 * ## 为什么两端各用自己的管线编译
 *
 * 只测 `packages/ui-web` 自己的 CSS 会漏掉真正会坏的那一段：pnpm 把 workspace 包 junction 进各 app 的
 * `node_modules`，`@source` 是否仍能解析到真实目录，取决于 app 的打包器怎么处理这条路径。
 * tailwindlabs/tailwindcss#19040 记录过 `@source` 指向 `node_modules` 时静默失效的形态。
 */

import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const WEB_ROOT = path.join(REPO_ROOT, 'apps', 'web');
const WEB_GLOBALS_CSS = path.join(WEB_ROOT, 'styles', 'globals.css');
const DESKTOP_DIST = path.join(REPO_ROOT, 'apps', 'desktop', 'dist');
const SHARED_STYLESHEET = path.join(REPO_ROOT, 'packages', 'ui-web', 'src', 'styles.css');

/**
 * 这些工具类**只在** `packages/ui-web` 的源码里出现，两个 app 的源码都没有。
 *
 * 因此它们出现在产物中，唯一可能的解释就是共享样式表的 `@source` 生效了。反过来，如果哪天有人把
 * `@source` 删掉，这个断言会立刻失败，而不是等到某次视觉回归被人注意到。
 *
 * 写���**转义后的 CSS 字面量**而不是正则：Tailwind 输出里任意值的括号会被转义成 `\(` / `\)`，
 * 用正则去匹配这串转义需要双层反斜杠，而那种写法一旦少一层就会静默地永远不匹配——一条恒真的断言
 * 比没有断言更糟。
 */
const SHARED_ONLY_UTILITIES = [
  'bg-\\(--app-page-bg\\)',
  'text-\\(--app-text\\)',
  'bg-\\(--app-surface\\)',
] as const;

/** 共源主题 token。断言存在，不在此断言取值——取值归 `packages/ui-web/tests/shared-theme.test.ts` 管。 */
const SHARED_THEME_TOKENS = ['--app-page-bg', '--app-surface', '--app-accent', '--app-focus-ring'] as const;

const expectSharedOutput = (css: string, artifact: string): void => {
  for (const utility of SHARED_ONLY_UTILITIES) {
    expect(css, `${artifact} 缺少只在 ui-web 源码中出现的工具类 ${utility}`).toContain(`.${utility}`);
  }
  expect(css, `${artifact} 缺少共源宽度原生单选的主题色`).toContain('.accent-\\(--app-accent-strong\\)');
  for (const token of SHARED_THEME_TOKENS) {
    expect(css, `${artifact} 缺少共源主题 token ${token}`).toContain(token);
  }
  // Creator 共享 JSX 的自定义布局也必须进入两端产物；仅有 token/utility 不足以证明闭包。
  const requireFromApp = createRequire(path.join(WEB_ROOT, 'package.json'));
  const postcss = createRequire(requireFromApp.resolve('@tailwindcss/postcss'))('postcss') as typeof import('postcss');
  const stylesheet = postcss.parse(css);
  // CSS layers are ordered by first declaration, even when that first occurrence is a block.
  // Loading Arena before Tailwind puts components below preflight: base's universal
  // padding/border reset then wins over shared input-field/result-card declarations.
  const layerOrder: string[] = [];
  stylesheet.walkAtRules('layer', (rule) => {
    if (rule.parent?.type !== 'root') return;
    for (const name of rule.params.split(',').map((value) => value.trim())) {
      if (!layerOrder.includes(name)) layerOrder.push(name);
    }
  });
  expect(layerOrder.filter((name) => ['theme', 'base', 'components', 'utilities'].includes(name)),
    `${artifact} must keep component padding/borders above the base reset`).toEqual(['theme', 'base', 'components', 'utilities']);

  const declarationsFor = (selector: string, baseOnly = false): Record<string, string> => {
    const declarations: Record<string, string> = {};
    const normalizeSelector = (value: string) => value.replace(/\[([^=\]]+)=['"]([^'"]+)['"]\]/g, '[$1=$2]');
    stylesheet.walkRules((rule) => {
      if (baseOnly && rule.parent?.type === 'atrule' && rule.parent.name === 'media') return;
      if (rule.selectors.some((value) => normalizeSelector(value) === normalizeSelector(selector))) {
        rule.walkDecls((declaration) => { declarations[declaration.prop] = declaration.value; });
      }
    });
    return declarations;
  };
  // 字体声明一致仍不等于实际字形一致；此处只守住构建后的显式回退契约。
  const family = (value: string | undefined) => value?.replace(/[\s'"]/g, '');
  // 宽屏 Arena 结果不能落回通用 .card 的 500px；规则必须随共享闭包进入两个真实产物。
  expect(declarationsFor('.arena-page-shell .card')['max-width'], artifact).toBe('none');
  expect(declarationsFor('.battle-lite-shell .card')['max-width'], artifact).toBe('none');
  // Both hosts render the member proposal workspace, including its preview/sync buttons.
  expect(declarationsFor('.arena-cta-button')).toMatchObject({ width: '100%', cursor: 'pointer' });
  expect(declarationsFor('.arena-cta-button--preview').background, artifact).toContain('linear-gradient');
  expect(declarationsFor('.arena-cta-button--sync').background, artifact).toContain('linear-gradient');
  expect(declarationsFor('.arena-cta-button:disabled').cursor, artifact).toBe('not-allowed');
  expect(declarationsFor('.arena-cta-button:focus-visible').outline, artifact).toContain('var(--app-accent)');
  expect(declarationsFor('.arena-cta-button:focus-visible')['outline-offset'], artifact).toBe('3px');
  const sans = 'Arial,MicrosoftYaHei,PingFangSC,NotoSansCJKSC,NotoSansSC,sans-serif';
  const mono = 'ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,LiberationMono,CourierNew,MicrosoftYaHei,PingFangSC,NotoSansCJKSC,NotoSansSC,monospace';
  expect(family(declarationsFor(':root')['--app-font-sans']), artifact).toBe(sans);
  expect(family(declarationsFor(':root')['--app-font-mono']), artifact).toBe(mono);
  expect(declarationsFor('.font-mono')['font-family'], artifact).toBe('var(--app-font-mono)');
  expect(declarationsFor('.font-sans')['font-family'], artifact).toBe('var(--app-font-sans)');
  // Arena 操作反馈的紧凑布局由共享视图消费，两端编译必须保留同一色阶及窄窗换行。
  for (const tone of ['red', 'yellow']) {
    expect(declarationsFor(`.bg-${tone}-100`)['background-color'], artifact).toBe(`var(--color-${tone}-100)`);
    expect(declarationsFor(`.text-${tone}-800`).color, artifact).toBe(`var(--color-${tone}-800)`);
  }
  expect(declarationsFor('.wrap-anywhere')['overflow-wrap'], artifact).toBe('anywhere');
  for (const tone of ['error', 'warning']) {
    expect(declarationsFor(`.battle-lite-alert--${tone}`).color?.replace(/\s/g, ''), artifact).toBe(`var(--battle-lite-${tone}-text,var(--app-text))`);
    expect(declarationsFor(`.battle-lite-alert--${tone}`).background?.replace(/\s/g, ''), artifact).toBe(`var(--battle-lite-${tone}-bg,var(--app-surface))`);
    expect(declarationsFor(":root[data-color-mode='dark'] .battle-lite-shell")[`--battle-lite-${tone}-text`], artifact).toBeTruthy();
  }
  const layersFor = (selector: string, property: string, value: string): string[] => {
    const layers: string[] = [];
    stylesheet.walkRules((rule) => {
      if (!rule.selector.split(',').map((part) => part.trim()).includes(selector)) return;
      rule.walkDecls(property, (decl) => {
        if (decl.value !== value) return;
        let parent = rule.parent;
        while (parent && parent.type !== 'root') {
          if (parent.type === 'atrule' && parent.name === 'layer') layers.push(parent.params);
          parent = parent.parent;
        }
      });
    });
    return layers;
  };
  // Account actions consume the existing Button; its state classes must survive both host pipelines.
  const buttonUtilities = [
    'border-gray-300', 'bg-white', 'text-gray-800', 'hover\\:bg-gray-50',
    'dark\\:border-gray-600', 'dark\\:bg-gray-900', 'dark\\:text-gray-100', 'dark\\:hover\\:bg-gray-800',
    'focus-visible\\:ring-2', 'focus-visible\\:ring-fuchsia-500', 'focus-visible\\:ring-offset-2',
    'disabled\\:cursor-not-allowed', 'disabled\\:opacity-50', 'min-h-8', 'min-h-10',
  ];
  for (const utility of buttonUtilities) expect(css, `${artifact} 缺少账号按钮样式 ${utility}`).toContain(`.${utility}`);
  const buttonDeclarations = (utility: string): Record<string, string> => {
    const declarations: Record<string, string> = {};
    stylesheet.walkRules((rule) => {
      // Web keeps nested variant rules; Desktop flattens them during minification.
      if (rule.selectors.some((selector) => selector === `.${utility}` || selector.startsWith(`.${utility}:`))) {
        rule.walkDecls((declaration) => { declarations[declaration.prop] = declaration.value; });
      }
    });
    return declarations;
  };
  for (const size of [8, 10]) {
    expect(declarationsFor(`.min-h-${size}`)['min-height']?.replace(/\s/g, ''), artifact)
      .toBe(`calc(var(--spacing)*${size})`);
  }
  expect(buttonDeclarations('hover\\:bg-gray-50')['background-color'], artifact).toBe('var(--color-gray-50)');
  expect(buttonDeclarations('dark\\:hover\\:bg-gray-800')['background-color'], artifact).toBe('var(--color-gray-800)');
  expect(buttonDeclarations('focus-visible\\:ring-2')['--tw-ring-shadow'], artifact).toContain('2px');
  expect(buttonDeclarations('focus-visible\\:ring-fuchsia-500')['--tw-ring-color'], artifact).toBe('var(--color-fuchsia-500)');
  expect(buttonDeclarations('focus-visible\\:ring-offset-2')['--tw-ring-offset-width'], artifact).toBe('2px');
  expect(buttonDeclarations('disabled\\:cursor-not-allowed').cursor, artifact).toBe('not-allowed');
  // Local library actions reuse the primary/danger variants in both hosts.
  for (const [utility, property, token] of [
    ['bg-fuchsia-600', 'background-color', '--color-fuchsia-600'],
    ['hover\\:bg-fuchsia-700', 'background-color', '--color-fuchsia-700'],
    ['text-red-700', 'color', '--color-red-700'],
    ['hover\\:bg-red-50', 'background-color', '--color-red-50'],
    ['dark\\:text-red-300', 'color', '--color-red-300'],
    ['dark\\:hover\\:bg-red-950\\/40', 'background-color', '--color-red-950'],
  ]) expect(buttonDeclarations(utility)[property], artifact).toContain(token);
  // Brand visibility and modal scroll containment must survive each actual host pipeline.
  expect(declarationsFor('.theme-image-light').display, artifact).toBe('inline-block');
  expect(declarationsFor('.theme-image-dark').display, artifact).toBe('none');
  expect(declarationsFor(":root[data-color-mode='dark'] .theme-image-light").display, artifact).toBe('none');
  expect(declarationsFor(":root[data-color-mode='dark'] .theme-image-dark").display, artifact).toBe('inline-block');
  expect(declarationsFor('.overscroll-contain')['overscroll-behavior'], artifact).toBe('contain');
  expect(declarationsFor('.overscroll-none')['overscroll-behavior'], artifact).toBe('none');
  const modalViewportClass = '.max-h-\\[min\\(90dvh\\,calc\\(100dvh-2rem\\)\\)\\]';
  const modalViewportHeight = declarationsFor(modalViewportClass)['max-height'];
  expect(modalViewportHeight?.replace(/\s/g, '').replace(/calc\(([^()]*)\)/g, '$1'), artifact)
    .toBe('min(90dvh,100dvh-2rem)');

  expect(layersFor('body', 'font-family', 'var(--app-font-sans)'), artifact).toContain('base');
  // 插值语法不被旧 WebView 识别时，只让 background-image 失效，独立纯色底仍可读。
  // 构建器不能把两条长属性重新合成会整体失效的 background shorthand。
  for (const [selector, prefix] of [['.error-message', '--app-error'], ['.blue-theme .error-message', '--app-error-blue']]) {
    const error = declarationsFor(selector);
    expect(error['background-color'], artifact).toBe(`var(${prefix}-bg)`);
    expect(error['background-image'], artifact).toBe(`var(${prefix}-bg-gradient)`);
    expect(error.background, artifact).toBeUndefined();
  }
  expect(declarationsFor('.error-message').color, artifact).toBe('var(--app-error-text)');
  expect(declarationsFor('.blue-theme .error-message').color, artifact).toBeUndefined();
  expect(['95%', '.95', '0.95'], artifact).toContain(declarationsFor('.opacity-95').opacity);
  expect(layersFor('pre', 'font-family', 'var(--app-font-mono)'), artifact).toContain('base');
  expect(layersFor('.font-mono', 'font-family', 'var(--app-font-mono)'), artifact).toContain('utilities');
  for (const control of ['button', 'input', 'select', 'textarea']) {
    expect(layersFor(control, 'font', 'inherit'), artifact).toContain('base');
  }

  // Minification may merge html/body or code-family selectors. Inspect individual selector members.
  const fontRules: Record<string, string> = {};
  stylesheet.walkRules((rule) => {
    rule.walkDecls('font-family', (decl) => {
      for (const selector of rule.selector.split(',').map((value) => value.trim())) fontRules[selector] = decl.value;
    });
  });
  expect(fontRules.body, artifact).toBe('var(--app-font-sans)');
  expect(fontRules.pre, artifact).toBe('var(--app-font-mono)');
  // 问卷操作区不能退回宿主文字按钮；两端真实 CSS 都须带共享布局与焦点/主题。
  expect(declarationsFor('.ui-web-questionnaire-navigation'), artifact).toMatchObject({ display: 'grid' });
  expect(declarationsFor('.ui-web-questionnaire-navigation', true)['grid-template-columns']?.replace(/\s/g, ''), artifact)
    .toBe('minmax(0,1fr)minmax(0,3fr)');
  expect(declarationsFor('.ui-web-questionnaire-step-button'), artifact).toMatchObject({ 'min-height': '48px', 'border-radius': '12px' });
  expect(declarationsFor('.ui-web-questionnaire-step-button:focus-visible')['outline-offset'], artifact).toBe('3px');
  expect(declarationsFor('.blue-theme .ui-web-questionnaire-step-button').background, artifact).toContain('linear-gradient');
  // 结果保存与导出消费同一有限操作层级，不能只在 Desktop 加覆盖 CSS。
  expect(declarationsFor('.generate-button.ui-web-generation-submit')['margin-bottom'], artifact).toBe('0');
  expect(declarationsFor('.generate-button')['margin-bottom'], artifact).toBe('20px');
  expect(declarationsFor('.ui-web-generation-action'), artifact).toMatchObject({
    'min-height': '44px', 'border-radius': '12px', 'font-size': '16px',
  });
  expect(declarationsFor('.ui-web-generation-action--primary').background, artifact).toContain('linear-gradient');
  expect(declarationsFor('.ui-web-generation-action--secondary:hover:not(:disabled)')['border-color'], artifact).toBe('var(--app-accent)');
  expect(declarationsFor('.ui-web-generation-action--destructive').color, artifact).toBe('#b91c1c');
  expect(declarationsFor('.ui-web-generation-action:focus-visible')['outline-offset'], artifact).toBe('3px');
  expect(declarationsFor('.ui-web-generation-action:disabled'), artifact).toMatchObject({ cursor: 'not-allowed', transform: 'none' });
  expect(declarationsFor(":root[data-motion='reduce'] .ui-web-generation-action").transition, artifact).toBe('none');
  expect(declarationsFor(":root[data-motion='reduce'] .ui-web-generation-action:hover:not(:disabled)").transform, artifact).toBe('none');
  expect(declarationsFor('.blue-theme .ui-web-generation-action--primary').background, artifact).toContain('linear-gradient');
  expect(declarationsFor('.creator-workbench-shell .container'), artifact).toMatchObject({ 'max-width': 'none', padding: '0' });
  expect(declarationsFor('.creator-workbench-shell .card'), artifact).toMatchObject({ 'max-width': 'none', 'margin-top': '1rem' });
  expect(declarationsFor('.creator-workbench-shell .result-card'), artifact).toMatchObject({ 'max-width': 'none' });
  // Result chrome keeps its common white foreground and content layer; the Web surface overrides only its background.
  expect(declarationsFor('.result-card'), artifact).toMatchObject({ background: 'var(--app-result-card-bg)' });
  expect(['white', '#fff', '#ffffff'], artifact).toContain(declarationsFor('.result-card').color);
  expect(declarationsFor('.result-content'), artifact).toMatchObject({ position: 'relative', 'z-index': '1' });
  expect(declarationsFor('.creator-workbench-shell .creator-workbench-sidebar'), artifact).toMatchObject({ position: 'sticky', top: '24px', 'align-self': 'start' });

  // Compact disclosure and recovery actions use Button utilities, including a visible replacement for outline-none.
  const compactActionDeclarations = (utility: string): Record<string, string> => {
    const values: Record<string, string> = {};
    stylesheet.walkRules((rule) => {
      if (rule.selectors.some((selector) => selector === `.${utility}` || selector.startsWith(`.${utility}:`))) {
        rule.walkDecls((decl) => { values[decl.prop] = decl.value; });
      }
    });
    return values;
  };
  expect(compactActionDeclarations('hover\\:underline')['text-decoration-line'], artifact).toBe('underline');
  expect(compactActionDeclarations('focus-visible\\:ring-2')['--tw-ring-shadow'], artifact).toContain('2px');
  expect(compactActionDeclarations('focus-visible\\:ring-2')['box-shadow'], artifact).toContain('var(--tw-ring-shadow)');
  expect(compactActionDeclarations('focus-visible\\:ring-fuchsia-500')['--tw-ring-color'], artifact).toBe('var(--color-fuchsia-500)');
  expect(compactActionDeclarations('dark\\:text-purple-300').color, artifact).toBe('var(--color-purple-300)');
  expect(compactActionDeclarations('disabled\\:cursor-not-allowed').cursor, artifact).toBe('not-allowed');
  expect(['50%', '.5', '0.5'], artifact).toContain(compactActionDeclarations('disabled\\:opacity-50').opacity);
};

const compileWebCss = async (): Promise<string> => {
  const requireFromApp = createRequire(path.join(WEB_ROOT, 'package.json'));
  const pluginPath = requireFromApp.resolve('@tailwindcss/postcss');
  const postcss = createRequire(pluginPath)('postcss') as typeof import('postcss');
  const plugin = (await import(pluginPath)).default as never;
  const result = await postcss([plugin as never]).process(readFileSync(WEB_GLOBALS_CSS, 'utf8'), {
    from: WEB_GLOBALS_CSS,
  });
  return result.css;
};

const readBuiltCss = (assetDirectory: string): string | null => {
  if (!existsSync(assetDirectory)) return null;
  const cssFiles = readdirSync(assetDirectory).filter((name) => name.endsWith('.css'));
  if (cssFiles.length === 0) return null;
  return cssFiles.map((name) => readFileSync(path.join(assetDirectory, name), 'utf8')).join('\n');
};

const readWebLibraryBuiltCss = (): string | null => {
  const html = path.join(WEB_ROOT, '.next', 'server', 'app', 'local-library.html');
  if (!existsSync(html)) return null;
  // Next splits CSS; cascade order comes from the page's links, not directory enumeration.
  const links = [...readFileSync(html, 'utf8').matchAll(/<link\b[^>]*>/g)]
    .filter(([tag]) => /rel="stylesheet"/.test(tag))
    .map(([tag]) => /href="\/_next\/(static\/css\/[^"?]+\.css)"/.exec(tag)?.[1])
    .filter((file): file is string => file !== undefined);
  expect(links.length, 'Web local-library production page must load its stylesheet').toBeGreaterThan(0);
  return links.map((file) => readFileSync(path.join(WEB_ROOT, '.next', file), 'utf8')).join('\n');
};

describe('shared result surface CSS contract', () => {
  it('keeps result card layout and white controls in the shared product stylesheet', () => {
    const requireFromApp = createRequire(path.join(WEB_ROOT, 'package.json'));
    const postcss = createRequire(requireFromApp.resolve('@tailwindcss/postcss'))('postcss') as typeof import('postcss');
    const rules = postcss.parse(readFileSync(path.join(REPO_ROOT, 'packages/ui-web/src/product-shell.css'), 'utf8'));
    const declarationsFor = (selector: string): Record<string, string> => {
      const values: Record<string, string> = {};
      rules.walkRules(selector, (rule) => { rule.walkDecls((decl) => { values[decl.prop] = decl.value; }); });
      return values;
    };
    expect(declarationsFor('.result-card')).toMatchObject({ background: 'var(--app-result-card-bg)', color: 'white' });
    expect(declarationsFor('.result-content')).toMatchObject({ position: 'relative', 'z-index': '1' });
    expect(declarationsFor('.save-button')).toMatchObject({ color: 'white', background: 'rgba(255, 255, 255, 0.2)' });
    expect(readFileSync(SHARED_STYLESHEET, 'utf8')).toContain('--app-result-card-bg:');
  });
});

describe('shared theme reaches the Web production stylesheet', () => {
  it('compiles shared-only utilities and carries the shared theme tokens', async () => {
    const css = await compileWebCss();
    expectSharedOutput(css, 'Web 产物');
    expect(css).toMatch(/\.ui-web-questionnaire-navigation\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*2fr\)\s*minmax\(0,\s*3fr\)/);
    expect(css).toContain('.ui-web-questionnaire-step-button--previous');
    const builtCss = readWebLibraryBuiltCss();
    if (builtCss !== null) expectSharedOutput(builtCss, 'Web Next production 产物');
    for (const selector of ['.battle-lite-shell', '.battle-lite-panel', '.battle-lite-surface-card', '.battle-lite-hero-card', '.battle-lite-danger-button', '.battle-lite-chip-active', '.battle-lite-modal-surface', '.battle-lite-file-input']) {
      expect(css, `Web 产物缺少共享竞技场样式 ${selector}`).toContain(selector);
    }
    expect(css).toContain('--battle-lite-panel-bg');
    expect(css).toContain('--battle-lite-hero-shadow');
    const requireFromApp = createRequire(path.join(WEB_ROOT, 'package.json'));
    const postcss = createRequire(requireFromApp.resolve('@tailwindcss/postcss'))('postcss') as typeof import('postcss');
    const footerMargins: string[] = [];
    postcss.parse(css).walkRules('.footer', (rule) => {
      rule.walkDecls('margin-top', (decl) => { footerMargins.push(decl.value); });
    });
    expect(footerMargins).toEqual(['30px']);
  }, 60_000);
});

describe('shared theme reaches the Desktop production stylesheet', () => {
  it('compiles shared-only utilities and carries the shared theme tokens', () => {
    const css = readBuiltCss(path.join(DESKTOP_DIST, 'assets'));

    // Desktop 的产物需要先构建一次。跳过而不是伪造：一条会因为构建顺序而随机跳过的断言等于没有断言；
    // desktop-ci 的 `Verify desktop frontend` 步骤会在真实构建之后跑这条，因此那里不会跳过。
    if (css === null) {
      expect(
        existsSync(DESKTOP_DIST),
        'apps/desktop/dist 不存在。请先运行 `pnpm --filter @mahoshojo/desktop run build` 再运行本测试。',
      ).toBe(false);
      return;
    }

    expectSharedOutput(css, 'Desktop 产物');
  });
});

describe('product typography has a single owner', () => {
  it('does not let host body or the blue theme replace shared font families', () => {
    for (const file of [WEB_GLOBALS_CSS, path.join(WEB_ROOT, 'styles', 'blue-theme.css'), path.join(REPO_ROOT, 'apps', 'desktop', 'src', 'styles', 'globals.css')]) {
      // gc-card is a deliberately separate decorative Web card, not a global host font.
      const css = readFileSync(file, 'utf8').replace(/\.gc-card\s*\{[^}]*\}/g, '');
      expect(css, file).not.toMatch(/font-family\s*:/);
    }
  });
});

describe('Tailwind stays a single per-app compilation', () => {
  it('keeps exactly one Tailwind entrypoint in the Web stylesheet', () => {
    const globalsCss = readFileSync(WEB_GLOBALS_CSS, 'utf8');

    expect(globalsCss.match(/@import "tailwindcss";/g)).toHaveLength(1);
    expect(globalsCss).toContain('@import "@mahoshojo/ui-web/styles.css";');
    expect(globalsCss).toContain("@custom-variant dark (&:where([data-color-mode='dark'], [data-color-mode='dark'] *));");
  });

  it('does not import tailwindcss from the shared stylesheet', () => {
    const sharedStyles = readFileSync(SHARED_STYLESHEET, 'utf8');

    // 每个 app 一次编译，共享包只提供 token 与 @source。两处引入会让两套 preflight 与两层 theme
    // 同时存在，并让上面那条唯一入口不变量失去意义。
    expect(sharedStyles).not.toMatch(/@import\s+['"]tailwindcss['"]/);
    expect(sharedStyles).toContain('@source "./**/*.{ts,tsx}";');
  });

  it('does not leave a second copy of the shared tokens behind in the Web stylesheet', () => {
    const globalsCss = readFileSync(WEB_GLOBALS_CSS, 'utf8');

    // token 的所有权已经转移。判据是**定义**（`--app-x:`）而不是 token 名的出现：同一个文件里还有
    // 几百处 `data-color-mode` 与 `var(--app-*)` 的消费点，那是正确的，不该被这条断言波及。
    // 若 app 侧还留一份定义，两份会按 CSS 层叠互相覆盖，而症状是"改了共享主题 Web 没反应"或反之
    // ——一个不会报错的静默分叉。
    expect(globalsCss).not.toMatch(/--app-[a-z0-9-]+\s*:/);
    expect(globalsCss).not.toMatch(/--creator-[a-z0-9-]+\s*:/);
    expect(globalsCss).toContain('@import "@mahoshojo/ui-web/arena.css";');
    expect(globalsCss).not.toMatch(/--battle-lite-[a-z0-9-]+\s*:/);
    const arenaCss = readFileSync(path.join(REPO_ROOT, 'packages/ui-web/src/arena/styles.css'), 'utf8');
    expect(arenaCss).toMatch(/var\(--app-surface\)/);
    expect(arenaCss).toContain(":root[data-color-mode='dark'] .battle-lite-shell");
    expect(arenaCss).toContain('@media (prefers-color-scheme: dark)');
  });
});


describe('共享浅色背景在两种暗色入口下均有映射', () => {
  const css = readFileSync(path.join(REPO_ROOT, 'packages/ui-web/src/product-shell.css'), 'utf8');
  for (const root of [":root[data-color-mode='dark']", ':root:not([data-color-mode])']) {
    it(root, () => {
      const blocks = css.split('}');
      for (const name of ['amber-50/60', 'purple-50/60', 'pink-50/60', 'indigo-50/70', 'rose-50/60']) {
        const selector = root + ' .bg-' + name.replace('/', '\\/');
        expect(blocks.find(block => block.includes(selector)), selector).toContain('background-color: var(--app-surface-70)');
      }
      const hover = blocks.find(block => block.includes(root + ' :is(') && block.includes('.hover\\:bg-gray-100'));
      expect(hover).toContain('.hover\\:bg-amber-50\\/60');
      expect(hover).toContain(':hover:not([class*="dark:hover:bg-"])');
    });
  }
});

describe('product footer spacing has a single owner', () => {
  it('uses the mature Web spacing in shared CSS without a host override', () => {
    const shared = readFileSync(path.join(REPO_ROOT, 'packages/ui-web/src/product-shell.css'), 'utf8');
    const footer = shared.match(/\.footer\s*\{([^}]+)\}/)?.[1];
    expect(footer).toMatch(/margin-top:\s*30px;/);
    for (const file of [WEB_GLOBALS_CSS, path.join(WEB_ROOT, 'styles', 'blue-theme.css'), path.join(REPO_ROOT, 'apps/desktop/src/styles/globals.css')]) {
      const css = readFileSync(file, 'utf8');
      for (const block of css.matchAll(/\.footer\s*\{([^}]+)\}/g)) {
        expect(block[1], file).not.toMatch(/margin(?:-top)?\s*:/);
      }
    }
  });
});
