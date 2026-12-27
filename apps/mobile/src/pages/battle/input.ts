import { ARENA_CANONICAL_CAPABILITIES, ARENA_CANONICAL_RESOURCE_LIMITS, evaluateArenaBasicGenerationReadiness } from '@mahoshojo/contracts/arena-capabilities';
import { validateArenaAiInputJson } from '@mahoshojo/contracts/ai-execution';
import { SafeJsonValueSchema } from '@mahoshojo/contracts/json-value';
import { assembleArenaGenerationPrompt, buildArenaGenerationInputSnapshot } from '@mahoshojo/ai-core/arena-generation';
import { parseCombatantsFromText, type CombatantType } from '@mahoshojo/domain/arena-file-parser';
import { countBattleStoryCommitJsonBytes } from '@mahoshojo/domain/arena-story-commit';
import { ArenaScenarioSchema } from '@mahoshojo/domain/arena-scenario';
import { inferDataCardTemplate } from '@mahoshojo/domain/data-cards';
import { PRESET_LIST } from '@mahoshojo/domain/presets';
import { SCENARIO_PRESET_LIST } from '@mahoshojo/domain/scenario-presets';
import { isCardInternalKey } from '@mahoshojo/domain/story-prompt-data';
import { normalizeCustomStoryLength } from '@mahoshojo/domain/story-length';
import type { BattleModeKey, StoryLengthOption } from '@mahoshojo/ui-web/arena';
import type { DirectMessage } from '../../platform/direct';

export const MAX_FIGHTERS = ARENA_CANONICAL_CAPABILITIES.maxCombatants;
const inputLimit = ARENA_CANONICAL_RESOURCE_LIMITS.requestBodyBytes;
// 这个签名原件含共享安全 JSON 契约拒绝的 prototype 字段。原件修订后由预设回归测试提示解除。
export const availableScenarios = SCENARIO_PRESET_LIST.filter(item => item.filename !== 'S11_mayfly_bossfight_v1.json');
export const reporterInfo = { name: '记者', publication: '魔法少女速报' };
export type Source = { kind: 'preset' | 'local' | 'file'; id: string };
export interface Fighter {
  key: string;
  source: Source;
  name: string;
  type: CombatantType;
  data: Record<string, unknown>;
  guidance: string;
  teamId?: number;
}
export interface Scenario { source: Source; title: string; data: Record<string, unknown> }
export interface BattleDraft {
  roster: Fighter[];
  teams: { id: number; name: string; collapsed: boolean }[];
  mode: BattleModeKey;
  scenario: Scenario | null;
  guidance: string;
  length: StoryLengthOption;
  customLength: string;
  language: string;
}
export const emptyBattle = (): BattleDraft => ({
  roster: [], teams: [], mode: 'classic', scenario: null, guidance: '', length: 'default', customLength: '', language: 'zh-CN',
});

export function readiness(draft: BattleDraft) {
  const issues = evaluateArenaBasicGenerationReadiness({
    battleMode: draft.mode, combatantCount: draft.roster.length, hasScenario: Boolean(draft.scenario),
  });
  return issues.map(issue => issue.code === 'GENERATION_SCENARIO_REQUIRED'
    ? '请先选择一个情景。'
    : '当前模式至少需要 ' + ARENA_CANONICAL_CAPABILITIES.minCombatantsByMode[draft.mode] + ' 名角色。');
}

const bytes = (text: string) => new TextEncoder().encode(text).byteLength;

export function readBattleJson(text: string) {
  if (bytes(text) > inputLimit) throw new Error('输入超过竞技场 12 MiB 上限。');
  let json: unknown;
  try { json = JSON.parse(text.replace(/^\uFEFF/, '')); }
  catch { throw new Error('未读到有效的 JSON，请检查文件或粘贴内容。'); }
  if (!SafeJsonValueSchema.safeParse(json).success) throw new Error('JSON 含有不安全字段或过于复杂。');
  return json;
}

export async function readPreset(kind: 'character' | 'scenario', filename: string, signal: AbortSignal) {
  const list = kind === 'character' ? PRESET_LIST : SCENARIO_PRESET_LIST;
  if (!list.some(item => item.filename === filename)) throw new Error('所选预设不在内置目录中。');
  const folder = kind === 'character' ? '/presets/' : '/scenario-presets/';
  const response = await fetch(folder + encodeURIComponent(filename), { credentials: 'omit', redirect: 'error', signal });
  if (!response.ok) throw new Error('无法读取内置预设，请重新选择。');
  return readBattleJson(await response.text());
}

export async function readFighters(value: unknown, source: Source, existingCount: number): Promise<Fighter[]> {
  const items = Array.isArray(value) ? value : [value];
  if (!items.length || (source.kind !== 'file' && items.length !== 1)) throw new Error('请选择有效的角色卡。');
  if (existingCount + items.length > MAX_FIGHTERS) throw new Error('参战者最多 ' + MAX_FIGHTERS + ' 名，本次未添加。');
  for (const data of items) {
    const template = inferDataCardTemplate(data);
    if (template === 'scenario' || template === 'general-scenario' || template === 'unknown') {
      throw new Error('请添加角色卡，情景卡请在情景模式单独选择。');
    }
  }
  const parsed = await parseCombatantsFromText(JSON.stringify(items), { existingCount, maxCombatants: MAX_FIGHTERS });
  return parsed.map((item, index) => {
    const data = item.data as Record<string, unknown>;
    const name = data.codename || data.name;
    if (typeof name !== 'string' || !name.trim()) throw new Error('角色缺少可用的名字或代号。');
    return { key: [source.kind, source.id, index].join(':'), source, name: name.trim(), type: item.type, data, guidance: '' };
  });
}

export async function readFighterFiles(files: readonly File[], existingCount: number, signal: AbortSignal) {
  if (files.reduce((total, file) => total + file.size, 0) > inputLimit) throw new Error('所选文件合计超过 12 MiB。');
  const additions: Fighter[] = [];
  for (const file of files) {
    signal.throwIfAborted();
    const value = readBattleJson(await file.text());
    additions.push(...await readFighters(value, { kind: 'file', id: crypto.randomUUID() }, existingCount + additions.length));
  }
  signal.throwIfAborted();
  return additions;
}

export function readScenario(value: unknown, source: Source): Scenario {
  const parsed = ArenaScenarioSchema.safeParse(value);
  if (parsed.success) {
    const data: Record<string, unknown> = parsed.data;
    const title = parsed.data.title.trim();
    if (title && (data.elements != null || (typeof data.content === 'string' && data.content.trim()))) {
      return { source, title, data };
    }
  }
  throw new Error('请使用有标题和正文的情景卡。');
}

// 只清理发往 Direct 的副本。嵌套原件、问卷原答、历史和控制字段都不参与普通战斗。
const omitted = new Set([
  '_tavern', 'userAnswers', 'arena_history', 'current_state', 'narrativeHistory', 'sourceCardData',
  'signatureVersion', 'signatureKeyId', 'apiKey', 'api_key', 'authorization', 'accessToken',
]);
function projectData(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(projectData);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => key === 'templateId' || (!omitted.has(key) && !isCardInternalKey(key)))
    .map(([key, child]) => [key, projectData(child)]));
}

export function checkInputSize(roster: Fighter[], scene: Scenario | null) {
  try { countBattleStoryCommitJsonBytes([roster.map(item => item.data), scene?.data ?? null], inputLimit); }
  catch { throw new Error('已选卡片合计超出 12 MiB 上限，请减少角色或精简原文。'); }
}

export function battleMessages(draft: BattleDraft): DirectMessage[] {
  const issues = readiness(draft);
  if (issues.length > 0) throw new Error(issues.join(' '));
  if (draft.roster.length > MAX_FIGHTERS) throw new Error('参战人数超过上限。');
  const scene = draft.mode === 'scenario' ? draft.scenario : null;
  checkInputSize(draft.roster, scene);
  const payload = buildArenaGenerationInputSnapshot({
    combatants: draft.roster.map(entry => ({
      type: entry.type, data: projectData(entry.data), isValid: false, isPreset: entry.source.kind === 'preset',
      filename: entry.source.kind === 'preset' ? entry.source.id : '', teamId: entry.teamId, characterGuidance: entry.guidance,
    })),
    teams: draft.teams.map(({ id, name }) => ({ id, name })),
    battleMode: draft.mode, reportFormat: 'markdown', arenaFreeRankingEnabled: false,
    scenario: { content: scene ? projectData(scene.data) as Record<string, unknown> : null, fileName: null },
    scenarioDisplayName: scene?.title ?? null,
    auxScenarios: [], materials: [], selectedLanguage: draft.language, narrativeHistoryEntries: [], adjudicationEvents: [],
    storyLength: draft.length, customStoryLength: normalizeCustomStoryLength(draft.customLength),
    settings: {
      userGuidance: draft.guidance.trim(), readArenaHistory: false, readArenaHistoryLimit: 0, isArenaHistoryUnlimited: false,
      writeArenaHistory: false, readCurrentState: false, writeCurrentState: false,
      readNarrativeHistory: false, readNarrativeHistoryLimit: 0, isNarrativeHistoryUnlimited: false, writeNarrativeHistory: false,
    },
  });
  if (!validateArenaAiInputJson(JSON.stringify(payload))) throw new Error('竞技场输入过大或不完整，请精简后重试。');
  const prompt = assembleArenaGenerationPrompt({ payload, outputContract: 'stream-markdown', reporterInfo, adjudicationResults: [] });
  const messages: DirectMessage[] = [];
  if (prompt.systemPrompt) messages.push({ role: 'system', content: prompt.systemPrompt });
  messages.push({ role: 'user', content: prompt.prompt });
  if (bytes(JSON.stringify(messages)) > 1024 * 1024) throw new Error('直连请求超过 1 MiB，请精简卡面或减少参战角色。');
  return messages;
}
