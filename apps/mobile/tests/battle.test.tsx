import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PRESET_LIST } from '@mahoshojo/domain/presets';
import { SCENARIO_PRESET_LIST } from '@mahoshojo/domain/scenario-presets';
import { MobileError } from '../src/platform/bridge';
import { generateDirect, readProfile, type DirectProfile } from '../src/platform/direct';
import { download } from '../src/platform/files';
import BattlePage from '../src/pages/BattlePage';
import { BattleReader } from '../src/pages/battle/BattleReader';
import { moveWithinTeam } from '../src/pages/battle/Roster';
import {
  MAX_FIGHTERS, availableScenarios, battleMessages, emptyBattle, readBattleJson, readFighterFiles, readFighters, readPreset, readScenario, readiness,
} from '../src/pages/battle/input';
import { downloadReport, readReportFile, requestBattle } from '../src/pages/battle/report';

vi.mock('../src/platform/direct', () => ({ generateDirect: vi.fn(), readProfile: vi.fn() }));
vi.mock('../src/platform/files', () => ({ download: vi.fn(), MAX_FILE_BYTES: 8 * 1024 * 1024 }));

const profile: DirectProfile = {
  id: 'example', name: '本机配置', baseUrl: 'https://example.invalid', model: 'model-id', hasKey: true, allowPublicHttp: false,
};
const source = { kind: 'file', id: 'sample' } as const;
const fixture = async () => ({
  ...emptyBattle(),
  roster: await readFighters([
    { templateId: '通用角色', name: '辰星', content: '控制潮汐', _tavern: { raw: 'EXCLUDE_TAVERN' } },
    { templateId: '通用角色', name: '暮月', content: '折射微光', userAnswers: ['EXCLUDE_ANSWER'] },
  ], source, 0),
});
const fakeDirect = vi.mocked(generateDirect);

beforeEach(() => { vi.clearAllMocks(); });

describe('普通战斗素材与请求', () => {
  it('直接使用共源简洁竞技场，打开页面或预览不触发直连', async () => {
    const page = renderToStaticMarkup(<BattlePage navigate={vi.fn()} />);
    for (const label of ['普通战斗', '选择预设魔法少女', '本机角色卡库', '生成普通战报', '打开本地战报']) expect(page).toContain(label);
    expect(page).not.toMatch(/(?:href|src)="https?:/i);
    const draft = await fixture();
    expect(battleMessages(draft).map(message => message.role)).toEqual(['system', 'user']);
    expect(readProfile).not.toHaveBeenCalled();
    expect(fakeDirect).not.toHaveBeenCalled();
  });

  it('校验全部内置角色与情景，拒绝含 prototype 字段的蜉蝣原件', async () => {
    for (const preset of PRESET_LIST) {
      const text = readFileSync(new URL('../../../content/presets/' + preset.filename, import.meta.url), 'utf8');
      const [fighter] = await readFighters(readBattleJson(text), { kind: 'preset', id: preset.filename }, 0);
      expect(fighter.type, preset.filename).toBe(preset.type);
      expect(fighter.name).toBeTruthy();
    }
    for (const preset of SCENARIO_PRESET_LIST) {
      const text = readFileSync(new URL('../../../content/scenario-presets/' + preset.filename, import.meta.url), 'utf8');
      if (preset.filename === 'S11_mayfly_bossfight_v1.json') {
        expect(() => readBattleJson(text)).toThrow('不安全');
        expect(availableScenarios).not.toContain(preset);
      } else {
        expect(availableScenarios).toContain(preset);
        expect(readScenario(readBattleJson(text), { kind: 'preset', id: preset.filename }).title).toBeTruthy();
      }
    }
  });

  it('拒绝目录外预设、不安全字段、情景混入队员、超限输入与失败批次', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    try {
      await expect(readPreset('character', 'https://example.invalid/a', new AbortController().signal)).rejects.toThrow('目录');
      expect(fetcher).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
    expect(() => readBattleJson('{"__proto__":{}}')).toThrow('不安全');
    await expect(readFighters({ templateId: '通用情景', title: '情景', content: '内容' }, source, 0)).rejects.toThrow('角色卡');
    await expect(readFighters({ name: '甲', content: '正文' }, source, MAX_FIGHTERS)).rejects.toThrow('最多');
    const draft = await fixture();
    const files = [new File([JSON.stringify(draft.roster[0].data)], 'a.json'), new File(['invalid'], 'b.json')];
    await expect(readFighterFiles(files, 0, new AbortController().signal)).rejects.toThrow('有效');
    expect(draft.roster).toHaveLength(2);
    draft.roster[0].data.content = '字'.repeat(360000);
    expect(() => battleMessages(draft)).toThrow('1 MiB');
  });

  it('四种模式使用共源最低人数、情景和引导，排除原件、历史、来源身份及凭据', async () => {
    const draft = await fixture();
    const scene = readScenario({ templateId: '通用情景', title: '滩涂', content: 'SCENE_MARK' }, source);
    const chosen = draft.roster[0];
    chosen.guidance = '沿海边跑';
    Object.assign(chosen.data, {
      metadata: { note: 'EXCLUDE_META' }, signature: 'EXCLUDE_SIGN', arena_history: ['EXCLUDE_HISTORY'],
      current_state: 'EXCLUDE_STATE', creationInputs: { note: 'EXCLUDE_INPUTS' }, apiKey: 'EXCLUDE_KEY',
    });
    draft.guidance = '暴雨前夕';
    expect(readiness({ ...draft, mode: 'classic', roster: [chosen] })).toHaveLength(1);
    expect(readiness({ ...draft, mode: 'daily', roster: [chosen] })).toHaveLength(0);
    expect(() => battleMessages({ ...draft, mode: 'scenario' })).toThrow('情景');
    for (const mode of ['classic', 'daily', 'kizuna', 'scenario'] as const) {
      const text = JSON.stringify(battleMessages({ ...draft, mode, scenario: scene }));
      expect(text.includes('SCENE_MARK')).toBe(mode === 'scenario');
      expect(text).toContain('控制潮汐');
      expect(text).toContain('沿海边跑');
      expect(text).toContain('暴雨前夕');
      expect(text).not.toContain('EXCLUDE_');
    }
    expect(chosen.data.signature).toBe('EXCLUDE_SIGN');
  });

  it('组内移动不会改变其他分队的次序', async () => {
    const { roster } = await fixture();
    const input = [{ ...roster[0], teamId: 1 }, { ...roster[1], teamId: 2 }, { ...roster[1], key: 'third', teamId: 1 }];
    expect(moveWithinTeam(input, 1, 0, 1).map(entry => entry.key)).toEqual(['third', roster[1].key, roster[0].key]);
  });
});

describe('Direct 战报执行与安全阅读', () => {
  it('只派发一次并绑定当前连接，保留文本，JSON 能重新打开且不保存原始卡面', async () => {
    const draft = await fixture();
    const body = '# 月下交锋\n\n风起。';
    fakeDirect.mockImplementationOnce(async (_messages, _signal, onText) => { onText?.(body); return body; });
    const onText = vi.fn();
    const signal = new AbortController().signal;
    const onWait = vi.fn();
    const { report } = await requestBattle(draft, profile, signal, onText, onWait);
    expect(fakeDirect).toHaveBeenCalledTimes(1);
    expect(fakeDirect).toHaveBeenCalledWith(battleMessages(draft), signal, expect.any(Function), profile, { onWait });
    expect(onText).toHaveBeenCalledWith(body);
    expect(report?.completion).toBe('completed');
    await downloadReport(report!, 'txt');
    expect(download).toHaveBeenCalledWith(expect.stringMatching(/\.txt$/), body, 'text/plain');
    await downloadReport(report!, 'json');
    const exported = vi.mocked(download).mock.calls[1][1];
    expect(exported).not.toMatch(/EXCLUDE_|控制潮汐|example\.invalid/);
    const reopened = await readReportFile(new File([exported], '战报.json'));
    expect(reopened.completion).toBe('imported');
    expect(reopened.article.body).toBe(body);
  });

  it('取消保留片段、拒绝迟到结果，停止状态未知时不伪报已停止也不重发', async () => {
    const draft = await fixture();
    const controller = new AbortController();
    fakeDirect.mockImplementationOnce(async (_messages, _signal, onText) => {
      onText?.('刚刚开始'); controller.abort(); onText?.('迟到文本'); return '迟到结果';
    });
    const result = await requestBattle(draft, profile, controller.signal, vi.fn());
    expect(result.report).toMatchObject({ completion: 'partial', article: { body: '刚刚开始' } });
    expect(fakeDirect).toHaveBeenCalledTimes(1);
    fakeDirect.mockRejectedValueOnce(new MobileError('未能确认停止，请检查请求。'));
    const other = await requestBattle(draft, profile, new AbortController().signal, vi.fn());
    expect(other.message).toContain('未能确认停止');
    expect(other.report).toBeUndefined();
    expect(fakeDirect).toHaveBeenCalledTimes(2);
  });

  it('不渲染模型脚本、外部图片、可点击链接或 Web 战报', async () => {
    const input = '# 雨夜\n\n<script>alert(1)</script>\n\n![图](https://example.invalid/x.png)\n\n[外链](https://example.invalid/) [内部](/settings) [相对](foo.html) [跳转](#here)';
    const report = await readReportFile(new File([input], 'test.md'));
    const html = renderToStaticMarkup(<BattleReader report={report} disabled={false} onDownload={vi.fn()} />);
    expect(html).toContain('雨夜');
    expect(html).not.toMatch(/<(script|img|iframe|video|audio|object|a)\b|\shref=|\ssrc=/i);
    await expect(readReportFile(new File([JSON.stringify({ ...report, reportFormat: 'web' })], 'test.json'))).rejects.toThrow('普通文本');
  });
});
