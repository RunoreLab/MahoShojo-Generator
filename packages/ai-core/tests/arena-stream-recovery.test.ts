import { describe, expect, it } from 'vitest';
import { createArenaStreamProjector, describeArenaRecovery, recoverArenaTrailer } from '../src/arena-generation';

const combatants = [{ data: { codename: '雪绒' } }, { data: { name: 'SCP-682' } }];
const body = '正文'.repeat(180) + '\n';
const report = { headline: '湖面之雾与永劫之躯', winner: '雪绒' };
const impacts = [{ characterName: '雪绒', impact: '疲惫'.repeat(140) },
  { characterName: 'SCP-682 (通用角色)', currentStateSummary: '沉入湖底' }];
const json = JSON.stringify({ version: 1, report, impacts });
const project = (chunks: string[], strictTrailer = false, completed = true) => {
  const p = createArenaStreamProjector({ expectsMeta: true, recoverMarkdown: true, combatants, strictTrailer });
  const markdown = [...chunks.flatMap(chunk => p.push(chunk)), ...p.finish(completed).markdown].join('');
  return { markdown, ...p.result() };
};

describe('Arena Markdown trailer recovery', () => {
  it.each(['MAHOSHOHO_ARENA_META','MAHOSHOJOO_ARENA_META','MAHOSHOJ_ARENA_META',
    'MAHO_SHOJO_ARENA_META','MAHOSHOJO-ARENA-META','ARENA_META','ARENA_METADATA','MAHO_ARENA_META',
    'META','METADATA',''])('keeps %s out of streamed markdown and preserves original evidence', marker => {
    const raw = '<!-- ' + marker + ' ' + json + ' -->';
    const result = project([...body, ...raw]);
    expect(result.markdown).toBe(body);
    expect(result.metaEvent).toMatchObject({ type: 'meta', data: { raw, meta: { report, impacts: [
      impacts[0], { characterName: 'SCP-682', currentStateSummary: '沉入湖底' },
    ] } } });
    expect(describeArenaRecovery(raw)).toContain('→ MAHOSHOJO_ARENA_META');
  });

  it.each([json, 'ARENA_META: ' + json, '```json\n' + json + '\n```',
    '<!-- MAHOSHOJO_ARENA_META ' + json, '<!-- ARENA_META === ' + json.slice(0,-1) + ',} -->',
    '<!-- MAHOSHOJO_ARENA_META {"data":' + json + '} -->',
    '<!-- MAHOSHOJO_ARENA_META ```json\n' + json + '\n``` -->',
  ])('recovers complete payload %# across chunk boundaries', raw => {
    for (const chunks of [[body + raw], [...body, ...raw], [body, raw.slice(0,8), raw.slice(8)]]) {
      const result = project(chunks);
      expect(result.markdown).toBe(body);
      expect(result.metaEvent?.type).toBe('meta');
    }
  });

  it('preserves non-trailers and leaves strict and incomplete streams alone', () => {
    for (const raw of ['{"version":1,"report":{}}','<!-- META {} -->', '<!-- MAHOSHOJO_TELEMETRY_META ' + json + ' -->',
      '普通示例：\n```json\n' + json + '\n```', '<!-- ARENA_META ' + json + ' -->\n续文',
      '示例：\n' + json, '角色展示 ' + json, 'ARENA_META 是故事里的文字', json + '\n尾声']) {
      expect(project([...body, ...raw]).markdown).toBe(body + raw);
    }
    expect(project([body, json], true).markdown).toBe(body + json);
    expect(project([body, json], false, false).markdown).toBe(body + json);
    expect(describeArenaRecovery('<!-- MAHOSHOJO_ARENA_META ' + json + ' -->')).toBeNull();
  });

  it('does not guess ambiguous, unknown, duplicate or missing impacts or synthesize truncated data', () => {
    for (const roster of [[], [...combatants, combatants[0]]]) {
      expect(recoverArenaTrailer(body + json, roster)?.meta).toBeNull();
    }
    for (const payload of ['{}', json.slice(0,-1), json.replace('雪绒","impact', '陌生人","impact'),
      json.replace('SCP-682 (通用角色)', '雪绒'), json.replace('沉入湖底', '')]) {
      const raw = '<!-- ARENA_META ' + payload + ' -->';
      const result = project([body + raw]);
      expect(result.markdown).toBe(body);
      expect(result.metaEvent).toMatchObject({ type: 'meta_error', data: { raw } });
    }
  });
});
