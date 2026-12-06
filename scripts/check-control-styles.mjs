/**
 * 检查产品端原生控件的静态 class 引用，以及 Tailwind 重置后没有样式入口的裸按钮。
 * 各宿主分别编译实际 CSS：只在 Web 定义的 class 不能被算作 Desktop 已有定义。
 * `pnpm run check:control-styles` 可单独运行；workspace:invariants 顺序执行，避免与测试并发抢占资源。
 * 动态 class、运行时条件、CSS 层叠及可点击性仍需要人工/浏览器检查。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const requireFromRoot = createRequire(path.join(root, 'package.json'));
const requireFromWeb = createRequire(path.join(root, 'apps/web/package.json'));
const ts = requireFromRoot('typescript');
const pluginPath = requireFromWeb.resolve('@tailwindcss/postcss');
const postcss = createRequire(pluginPath)('postcss');
const tailwind = requireFromWeb('@tailwindcss/postcss');
const excludedDirs = new Set(['node_modules', 'dist', 'build', 'coverage', 'tests', '__tests__', 'generated']);
const controls = new Set(['a', 'button', 'input', 'select', 'textarea', 'summary']);

// 这是供测试识别上一题的语义标记；按钮实际外观由同一元素上的基础类提供。
const markerClasses = new Map([
  ['packages/ui-web/src/questionnaire/QuestionnaireNavigationActions.tsx', new Set(['ui-web-questionnaire-step-button--previous'])],
]);

function filesUnder(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith('.') || excludedDirs.has(entry.name)) return [];
    const file = path.join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(file) : /\.[jt]sx$/.test(entry.name) ? [file] : [];
  });
}

/** PostCSS 解析规则后解码 selector 中的 CSS 转义；不把声明值当作类名。 */
export function readStyleClassNames(css) {
  const names = new Set();
  postcss.parse(css).walkRules((rule) => {
    const classToken = /\.((?:[-_a-zA-Z0-9\u0080-\uffff]|\\(?:[0-9a-fA-F]{1,6}[ \t\r\n\f]?|[^\r\n\f]))+)/g;
    for (const match of rule.selector.matchAll(classToken)) {
      names.add(match[1].replace(/\\([0-9a-fA-F]{1,6})[ \t\r\n\f]?|\\([^\r\n\f])/g,
        (_, hex, escaped) => hex ? String.fromCodePoint(parseInt(hex, 16)) : escaped));
    }
  });
  return names;
}

/** 管理端允许裸按钮，因为它通过全局 button 规则提供边框与底色。 */
export function hasNativeButtonAppearance(css) {
  let border = false, background = false;
  postcss.parse(css).walkRules((rule) => {
    if (!rule.selectors.some((selector) => selector.trim() === 'button')) return;
    // 仅接受无条件的全局规则，不把媒体查询内的按钮外观算作默认外观。
    for (let parent = rule.parent; parent && parent.type !== 'root'; parent = parent.parent) {
      if (parent.type === 'atrule' && parent.name !== 'layer') return;
    }
    rule.walkDecls((decl) => {
      if (decl.prop === 'border') border = !/^(?:none|0(?:px)?)\b/i.test(decl.value.trim());
      if (decl.prop === 'background' || decl.prop === 'background-color') background = !/^(?:none|transparent)$/i.test(decl.value.trim());
    });
  });
  return border && background;
}

function addAll(target, source) { for (const value of source) target.add(value); }

async function compile(file) {
  const absolute = path.join(root, file);
  const output = await postcss([tailwind()]).process(readFileSync(absolute, 'utf8'), { from: absolute });
  return readStyleClassNames(output.css);
}

/** 提取可静态确定的完整 class token；跳过拼接变量的半个词和条件表达式的判断部分。 */
function collectClassText(expression, parts, constants, seen = new Set()) {
  if (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression)) {
    parts.push(expression.text);
  } else if (ts.isIdentifier(expression)) {
    const value = constants.get(expression.text);
    if (value && !seen.has(expression.text)) {
      seen.add(expression.text); collectClassText(value, parts, constants, seen); seen.delete(expression.text);
    }
  } else if (ts.isTemplateExpression(expression)) {
    parts.push(expression.head.text.replace(/\S+$/, ''));
    let prefix = expression.head.text;
    for (const span of expression.templateSpans) {
      if ((!prefix || /\s$/.test(prefix)) && (!span.literal.text || /^\s/.test(span.literal.text))) {
        collectClassText(span.expression, parts, constants, seen);
      }
      const suffix = span.literal.text.replace(/^\S+/, '');
      parts.push(span.literal.kind === ts.SyntaxKind.TemplateTail ? suffix : suffix.replace(/\S+$/, ''));
      prefix = span.literal.text;
    }
  } else if (ts.isConditionalExpression(expression)) {
    collectClassText(expression.whenTrue, parts, constants, seen);
    collectClassText(expression.whenFalse, parts, constants, seen);
  } else if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
    collectClassText(expression.right, parts, constants, seen);
  } else if (ts.isBinaryExpression(expression) && [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(expression.operatorToken.kind)) {
    collectClassText(expression.left, parts, constants, seen);
    collectClassText(expression.right, parts, constants, seen);
  } else if (ts.isCallExpression(expression) && ts.isIdentifier(expression.expression)
    && ['clsx', 'classNames', 'cn', 'twMerge'].includes(expression.expression.text)) {
    for (const argument of expression.arguments) collectClassText(argument, parts, constants, seen);
  } else if (ts.isParenthesizedExpression(expression)) {
    collectClassText(expression.expression, parts, constants, seen);
  }
}

export function auditJsxSource({ file, source, styles, nativeButtonsStyled = false, markers = new Set() }) {
  const result = [];
  const document = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const localStyles = new Set();
  for (const match of source.matchAll(/<style\s+jsx[^>]*>\s*\{`([\s\S]*?)`\}\s*<\/style>/g)) addAll(localStyles, readStyleClassNames(match[1]));
  const constants = new Map();
  const duplicateConstants = new Set();
  function collectConstants(node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      if (constants.has(node.name.text)) duplicateConstants.add(node.name.text);
      else constants.set(node.name.text, node.initializer);
    }
    ts.forEachChild(node, collectConstants);
  }
  collectConstants(document);
  for (const name of duplicateConstants) constants.delete(name);

  function visit(node) {
    if (ts.isJsxOpeningLikeElement(node)) {
      const tag = node.tagName.getText(document);
      const attributes = node.attributes.properties;
      const role = attributes.find((item) => ts.isJsxAttribute(item) && item.name.getText(document) === 'role');
      const isButtonRole = role && ts.isJsxAttribute(role) && role.initializer && ts.isStringLiteral(role.initializer) && role.initializer.text === 'button';
      if (controls.has(tag) || isButtonRole) {
        const attr = attributes.find((item) => ts.isJsxAttribute(item) && item.name.getText(document) === 'className');
        const hasInlineStyle = attributes.some((item) => ts.isJsxAttribute(item) && item.name.getText(document) === 'style');
        const hasSpread = attributes.some((item) => ts.isJsxSpreadAttribute(item));
        const line = document.getLineAndCharacterOfPosition(node.getStart(document)).line + 1;
        const initializer = attr && ts.isJsxAttribute(attr) ? attr.initializer : undefined;
        const emptyClass = initializer && (ts.isStringLiteral(initializer) && !initializer.text.trim()
          || ts.isJsxExpression(initializer) && (!initializer.expression || initializer.expression.kind === ts.SyntaxKind.NullKeyword
            || ts.isIdentifier(initializer.expression) && initializer.expression.text === 'undefined'));
        if (tag === 'button' && !nativeButtonsStyled && (!attr || emptyClass) && !hasInlineStyle && !hasSpread) {
          result.push({ file, line, tag, problem: '缺少 className / style' });
        }
        if (attr && ts.isJsxAttribute(attr) && attr.initializer) {
          const parts = [];
          if (ts.isStringLiteral(attr.initializer)) parts.push(attr.initializer.text);
          else if (ts.isJsxExpression(attr.initializer) && attr.initializer.expression) collectClassText(attr.initializer.expression, parts, constants);
          const tokens = new Set(parts.join(' ').split(/\s+/).filter(Boolean));
          for (const token of tokens) {
            if (markers.has(token)) continue;
            const missing = styles.filter(({ names }) => !names.has(token) && !localStyles.has(token)).map(({ host }) => host);
            if (missing.length) result.push({ file, line, tag, problem: `未定义 class ${token} (${missing.join(', ')})` });
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(document);
  return result;
}

export async function scanControlStyles() {
  const [web, desktop] = await Promise.all([
    compile('apps/web/styles/globals.css'), compile('apps/desktop/src/styles/globals.css'),
  ]);
  addAll(web, readStyleClassNames(readFileSync(path.join(root, 'apps/web/styles/blue-theme.css'), 'utf8')));
  const adminCss = readFileSync(path.join(root, 'apps/admin/src/client/app.css'), 'utf8');
  const admin = readStyleClassNames(adminCss);
  const hostStyles = { web, desktop, admin };
  const groups = [
    { dir: 'packages/ui-web/src', hosts: ['web', 'desktop'] },
    { dir: 'apps/web', hosts: ['web'] },
    { dir: 'apps/desktop/src', hosts: ['desktop'] },
    { dir: 'apps/admin/src/client', hosts: ['admin'], nativeButtonsStyled: hasNativeButtonAppearance(adminCss) },
  ];
  const failures = [];
  let count = 0;
  for (const group of groups) {
    const files = filesUnder(path.join(root, group.dir));
    if (!files.length) throw new Error(`控件样式扫描目录为空：${group.dir}`);
    for (const absolute of files) {
      count++;
      const file = path.relative(root, absolute).replaceAll('\\', '/');
      failures.push(...auditJsxSource({ file, source: readFileSync(absolute, 'utf8'),
        styles: group.hosts.map((host) => ({ host, names: hostStyles[host] })),
        nativeButtonsStyled: group.nativeButtonsStyled, markers: markerClasses.get(file) }));
    }
  }
  return { count, failures };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { count, failures } = await scanControlStyles();
  if (failures.length) {
    for (const failure of failures) console.error(`${failure.file}:${failure.line} <${failure.tag}> ${failure.problem}`);
    process.exitCode = 1;
  } else console.log(`控件静态样式检查通过（${count} 个 JSX/TSX 文件）。`);
}
