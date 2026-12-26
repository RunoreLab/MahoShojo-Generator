import { jsonrepair } from 'jsonrepair';
import {
  STREAM_UPDATE_META_MARKERS, StreamUpdateMetaSchema, sanitizeStreamUpdateMeta,
  type NormalizedStreamUpdateMeta,
} from './stream-meta';

// Bound speculative buffering independently of the host's output budget.
export const RECOVERY_LIMIT = 32_768;
export const META_COMMENT_START = new RegExp(
  `<!---*\\s*(${STREAM_UPDATE_META_MARKERS.join('|')})\\b`, 'iu',
);
const candidateStart = /<!--(?=-*\s*(?:\{|```|[a-z_-]{0,40}meta(?:data)?\b))|(?:^|\n)[ \t]{0,3}(?:\{|```(?:json)?[ \t]*\r?\n|(?:---+[ \t]*)?[a-z_-]{0,40}meta(?:data)?\b)/giu;
export const recoveryStart = (text: string) => text.search(candidateStart);

const prefix = /^(?:<!---*\s*|---+\s*)?([a-z_-]{1,48})?\s*[:=：-]*\s*/iu;
const fence = '```';
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const token = (s: string) => s.replace(/\s+/gu, '').toLocaleLowerCase();

function arenaMarker(marker: string) {
  const compact = marker.toUpperCase().replace(/[-_]/gu, '');
  if (/^(?:MAHO)?ARENAMETA(?:DATA)?$/u.test(compact)) return true;
  const brand = /^(.*)ARENAMETA(?:DATA)?$/u.exec(compact)?.[1];
  if (!brand) return false;
  const expected = 'MAHOSHOJO';
  let i = 0;
  while (i < brand.length && brand[i] === expected[i]) i++;
  return Math.abs(brand.length - expected.length) <= 1 &&
    brand.slice(i + Number(brand.length >= expected.length)) === expected.slice(i + Number(brand.length <= expected.length));
}

function resolveName(name: string, roster: readonly unknown[]) {
  const names = roster.flatMap(c => {
    if (!record(c) || !record(c.data)) return [];
    const value = c.data.codename || c.data.name;
    return typeof value === 'string' && value.trim() ? [value.trim()] : [];
  });
  const exact = names.filter(n => token(n) === token(name));
  if (exact.length) return exact.length === 1 ? exact[0] : null;
  // Models sometimes copy the type suffix from the prompt's role heading.
  const bare = name.replace(/\s*[(（](?:魔法少女|残兽|通用角色)[)）]$/u, '');
  const matches = names.filter(n => token(n) === token(bare));
  return matches.length === 1 ? matches[0] : null;
}

function parseCompleteObject(text: string): unknown {
  if (!text.startsWith('{') || !text.endsWith('}')) return null;
  try { return JSON.parse(text); } catch {
    // Only allow trailing comma repair. Never synthesize a missing field or closing delimiter.
    const clean = text.replace(/"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/gu, part => part === ',' ? '' : part);
    if (clean === text) return null;
    try {
      const value = JSON.parse(clean);
      return JSON.stringify(value) === JSON.stringify(JSON.parse(jsonrepair(text))) ? value : null;
    } catch { return null; }
  }
}

export type RecoveredTrailer = {
  rawComment: string;
  strippedMarkdown: string;
  meta: NormalizedStreamUpdateMeta | null;
  error?: string;
};

export function recoverArenaTrailer(input: string, combatants: unknown, allowStandard = false): RecoveredTrailer | null {
  const offset = Math.max(0, input.length - RECOVERY_LIMIT);
  const tail = input.slice(offset);
  let attempts = 0;
  for (const hit of tail.matchAll(candidateStart)) {
    if (offset && !hit.index && !hit[0].startsWith('<!--')) continue;
    const start = offset + hit.index + hit[0].search(/\S/u);
    const rawComment = input.slice(start);
    const head = prefix.exec(rawComment)!;
    const marker = head[1] ?? '';
    const standard = STREAM_UPDATE_META_MARKERS.some(m => m === marker.toUpperCase());
    if (standard && !allowStandard) return null;
    const strong = standard || arenaMarker(marker);
    if (!strong && marker && !/^meta(?:data)?$/iu.test(marker)) continue;
    if (++attempts > 32) break;
    const comment = rawComment.startsWith('<!--');
    let body = rawComment.slice(head[0].length).trimEnd();
    if (comment && body.endsWith('-->')) body = body.slice(0, -3).trimEnd();
    if (body.startsWith(fence) && body.endsWith(fence)) {
      body = body.slice(3, -3).replace(/^json\b/iu, '').trim();
    }
    if (body.includes('-->') || body.includes('<!--')) continue;
    const strippedMarkdown = input.slice(0, start);
    if (/(?:示例|样例|例子|example|sample)\s*[:：]?\s*$/iu.test(strippedMarkdown)) continue;
    if (!body.startsWith('{')) {
      if (strong && comment && rawComment.trimEnd().endsWith('-->')) {
        return { rawComment, strippedMarkdown, meta: null, error: '检测到战报元数据，但缺少 JSON 对象' };
      }
      continue;
    }
    let value = parseCompleteObject(body);
    if (record(value) && Object.keys(value).length === 1) value = value.meta ?? value.data ?? value.payload ?? value;
    if (!strong && !(record(value) && value.version === 1 && record(value.report) &&
      Array.isArray(value.impacts) && value.impacts.length && Object.keys(value).every(k => ['version','report','impacts'].includes(k)))) continue;
    const invalid = (error: string): RecoveredTrailer => ({ rawComment, strippedMarkdown, meta: null, error });
    const parsed = StreamUpdateMetaSchema.safeParse(value);
    if (!parsed.success || parsed.data.version !== 1) {
      if (strong && (comment ? rawComment.trimEnd().endsWith('-->') || !body.includes('\n') : body.endsWith('}'))) {
        return invalid('检测到战报元数据，但 JSON 或版本无效');
      }
      continue;
    }
    const { report, impacts } = sanitizeStreamUpdateMeta(parsed.data);
    if (!(report?.headline && report.winner) && (!strong || !impacts?.length)) {
      if (strong) return invalid('战报元数据缺少有效的报告或角色变化');
      continue;
    }
    if (parsed.data.impacts?.length && parsed.data.impacts.length !== impacts?.length) {
      return invalid('角色变化缺少名称或存在重复条目');
    }
    const seen = new Set<string>();
    for (const item of impacts ?? []) {
      const name = resolveName(item.characterName, Array.isArray(combatants) ? combatants : []);
      if (!name || seen.has(token(name)) || !(item.impact || item.currentStateSummary)) {
        return invalid('角色变化为空、重复或无法唯一匹配本场参战者');
      }
      seen.add(token(name));
      item.characterName = name;
    }
    return { rawComment, strippedMarkdown, meta: { version: 1, ...(report && { report }), ...(impacts && { impacts }) } };
  }
  return null;
}

export function describeArenaRecovery(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const marker = prefix.exec(raw.trimStart())?.[1];
  const standard = META_COMMENT_START.exec(raw);
  if (standard) {
    if (!raw.trimEnd().endsWith('-->')) return raw.trimEnd().endsWith('}') ? marker + ' → 补全注释结束符' : null;
    try {
      const data = JSON.parse(raw.slice(standard[0].length, raw.lastIndexOf('-->')).trim().replace(/^[:=]\s*/u, ''));
      if (!record(data) || data.report || data.impacts || !(data.data || data.meta || data.payload)) return null;
    } catch { return marker + ' → 修复 JSON 格式'; }
    return marker + ' → 提取嵌套元数据';
  }
  return (marker || '无标记 JSON') + ' → MAHOSHOJO_ARENA_META';
}
