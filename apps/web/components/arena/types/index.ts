import type { NewsReport } from '@/components/BattleReportCard';
import type { UserAIProviderConfig } from '@/components/AiProviderSelector';
import type { CustomProviderPayload } from '@/lib/ai/custom-provider';
import type { Preset } from '@/lib/presets';
import type { AdjudicatorEvent, AdjudicationResult, CharacterCurrentState } from '@/types/arena';
import type { NormalizedStreamUpdateMeta } from '@/lib/arena/stream-meta';
import type { AIReasoningEnvelope } from '@/types/ai-reasoning';
import type { ArenaMaterialState } from '@/lib/arena/materials';
import type { ArenaGenerationConnectionState } from '@/lib/arena/resumable-generation-client';
import { MAX_ARENA_MATERIALS } from '@/lib/arena/materials';
import { MAX_ARENA_REFERENCE_ITEMS } from '@/lib/arena/resource-budget';

/** 参战角色上限；为 null 代表不限制数量。 */
export const MAX_COMBATANTS: number | null = null;
/** 单人 Arena 中辅助情景可独占的最大引用项数；实际与素材、问卷共享总预算。 */
export const MAX_AUX_SCENARIOS = MAX_ARENA_REFERENCE_ITEMS;
export { MAX_ARENA_MATERIALS };
export const ARENA_STATE_PREF_KEY = 'arena-history-state-preferences-v1';
export type { ArenaMaterialState };

export const hasCombatantLimit = (limit: number | null = MAX_COMBATANTS): limit is number =>
  typeof limit === 'number' && Number.isFinite(limit) && limit > 0;

export const isCombatantLimitReached = (count: number, limit: number | null = MAX_COMBATANTS): boolean =>
  hasCombatantLimit(limit) && count >= limit;

export const formatCombatantCount = (count: number, limit: number | null = MAX_COMBATANTS): string =>
  hasCombatantLimit(limit) ? `${count}/${limit}` : `${count}/无限制`;

export type { CombatantType } from '@mahoshojo/domain/arena-file-parser';
export type BattleMode = 'classic' | 'kizuna' | 'daily' | 'scenario';
export type StoryLengthOption = 'default' | 'short' | 'standard' | 'detailed' | 'long';
export type GenerationMode = 'non-stream' | 'stream';
/** 与当前结果一同保留的显示上下文；只在内存中存在，不含 Provider 凭据。 */
export type ArenaBattleResultContext = Readonly<{
  generationMode: GenerationMode;
  battleMode: BattleMode | null;
  scenarioDisplayName: string | null;
}>;
export type StreamTransportMode = 'sse';
import type { BattleReportCardWidthMode } from '@mahoshojo/ui-web/arena';
export type { BattleReportCardWidthMode } from '@mahoshojo/ui-web/arena';

import type {
  QuestionnaireSelection,
  QuestionnaireSelectionSource,
} from '@mahoshojo/domain/questionnaire-selection';
export type { QuestionnaireSelection, QuestionnaireSelectionSource };

export type StreamUpdateMetaDebug = {
  source: 'sse' | 'inline';
  parseOk: boolean;
  error?: string | null;
  raw?: string | null;
  rawTruncated?: boolean;
  meta?: NormalizedStreamUpdateMeta | null;
};

export interface BattleTeam {
  id: number;
  /** 多人 authority 中的 opaque team key；存在时发布必须原样保留。 */
  roomKey?: string;
  /** 分队名称（会传递给 AI）。 */
  name: string;
  /** 是否在列表中折叠。 */
  isCollapsed: boolean;
}

export interface UpdatedCombatantData {
  codename?: string;
  name?: string;
  arena_history: any;
  signature?: string;
  current_state?: CharacterCurrentState | null;
  [key: string]: any;
}

/**
 * 只在当前页面进程中保留的生成时修复上下文。
 * BYOK apiKey 不得进入 Zustand persist、D1、日志或遥测。
 */
export type ArenaGenerationRepairContext = Readonly<{
  generationId: string;
  customProvider: CustomProviderPayload | null;
  /** 原始请求的情景内容；缺失时不得从下一场草稿补充。 */
  scenario?: Record<string, unknown> | null;
}>;

export type { CombatantData } from '@mahoshojo/domain/arena-file-parser';
import type { CombatantData } from '@mahoshojo/domain/arena-file-parser';

export type { ArenaRandomCombatantPlaceholder as RandomCombatantPlaceholder } from '@mahoshojo/domain/arena-random-combatants';
import type { ArenaRandomCombatantPlaceholder as RandomCombatantPlaceholder } from '@mahoshojo/domain/arena-random-combatants';

export type Combatant = CombatantData | RandomCombatantPlaceholder;

/** 显式 roster 引用与旧文件名/来源别名分离，避免用户文本被解释为 UI key。 */
export type CombatantIdentifier = string | { readonly rosterKey: string };

export interface ScenarioState {
  content: Record<string, unknown> | null;
  fileName: string | null;
  /** 内容签名验证结果，不代表其来自内置预设。 */
  isNative: boolean;
  /** 仅当内容由当前应用的内置情景目录选入时为 true。 */
  isPreset?: boolean;
  /** 从多人 authority materialize 后保留原始 opaque resource key。 */
  arenaRoomKey?: string;
  adjudicationSourceKey?: string;
  sourceDataCardId?: string;
  sourceDataCardDescription?: string;
  sourceDataCardCreatedAt?: string;
  sourceDataCardUpdatedAt?: string;
  sourceDataCardName?: string;
  sourceIsPublic?: boolean;
  sourceAuthor?: string;
  sourceDataCardUsageCount?: number;
  sourceDataCardLikeCount?: number;
  sourceDataCardFavoriteCount?: number;
}

export type AuxiliaryScenarioState = Omit<ScenarioState, 'content'> & {
  id: string;
  content: Record<string, unknown>;
};

export interface BattleSettings {
  readArenaHistory: boolean;
  readArenaHistoryLimit: number;
  isArenaHistoryUnlimited: boolean;
  writeArenaHistory: boolean;
  readCurrentState: boolean;
  writeCurrentState: boolean;
  readNarrativeHistory: boolean;
  readNarrativeHistoryLimit: number;
  isNarrativeHistoryUnlimited: boolean;
  writeNarrativeHistory: boolean;
  streamTransport: StreamTransportMode;
  userGuidance: string;
  battleReportCardWidthMode?: BattleReportCardWidthMode;
  battleReportCardWidthPx?: number;
}

export interface LanguageOption {
  code: string;
  name: string;
}

export interface PresetCollections {
  magicalGirl: Preset[];
  canshou: Preset[];
}

export interface BattleApiResponse {
  report: NewsReport;
  updatedCombatants: UpdatedCombatantData[];
  adjudicationResults?: AdjudicationResult[];
  /** 本次战报生成记录 ID（用于排位结算查询等增强功能）。 */
  generationId?: string;
  /** AI 原始 impacts（用于战报插图提示词，来源必须为本次 AI 输出）。 */
  impacts?: BattleAiImpact[];
}

export interface BattleAiImpact {
  characterName: string;
  impact?: string;
  currentStateSummary?: string;
}

export interface BattleStoreState {
  /** 本次请求首次可预览通知：仅内存，不持久化、不由历史恢复填充。 */
  resultNavigation?: { request: object; signal?: AbortSignal } | null;
  combatants: Combatant[];
  teams: BattleTeam[];
  scenario: ScenarioState;
  auxScenarios: AuxiliaryScenarioState[];
  materials: ArenaMaterialState[];
  selectedQuestionnaires: QuestionnaireSelection[];
  battleMode: BattleMode;
  generationMode: GenerationMode;
  reportFormat: 'markdown' | 'web';
  webPackageRef: import('@mahoshojo/contracts/web-package').WebPackageRef | null;
  resultReportFormat: 'markdown' | 'web';
  resultContext: ArenaBattleResultContext | null;
  resultWebPackage: import('@mahoshojo/contracts/web-package').WebPackageArtifact | null;
  resultWebReady: boolean;
  /** 是否启用“自由排位”计分（默认关闭；仅影响 free 队列）。 */
  arenaFreeRankingEnabled: boolean;
  strictRandomMatchEnabled: boolean;
  isStreaming: boolean;
  streamingMarkdown: string | null;
  streamReporterInfo: NewsReport['reporterInfo'] | null;
  streamUserGuidance: string | null;
  streamCharacterGuidances: NonNullable<NewsReport['characterGuidances']> | null;
  streamAiUsage: NewsReport['aiUsage'] | null;
  streamAiModel: string | null;
  streamNarrativeHistoryReadCount: number | null;
  streamReasoning: AIReasoningEnvelope | null;
  streamUpdateMetaDebug: StreamUpdateMetaDebug | null;
  /**
   * 流式生成软超时提示（仅提示、不切断）。
   * 例如：已超过 600 秒仍未结束生成。
   */
  streamSoftTimeoutWarning: string | null;
  latestAiImpacts: BattleAiImpact[] | null;
  storyLength: StoryLengthOption;
  customStoryLength: string;
  selectedLanguage: string;
  /** 最近一次生成战报的 generationId（用于排位结算展示）。 */
  lastGenerationId: string | null;
  /** 当前 generation 对应的原始 Provider 请求快照；只允许内存态。 */
  lastGenerationRepairContext: ArenaGenerationRepairContext | null;
  /** 当前 roster 已应用非权威 repair 的 generation；同 generation 权威重试必须禁用。 */
  repairAppliedGenerationId: string | null;
  settings: BattleSettings;
  adjudicationEvents: AdjudicatorEvent[];
  adjudicationResults: AdjudicationResult[] | null;
  newsReport: NewsReport | null;
  updatedCombatants: UpdatedCombatantData[];
  error: string | null;
  isGenerating: boolean;
  /** 当前可恢复生成的连接生命周期状态；仅保留在内存，不持久化。 */
  arenaGenerationConnectionState: ArenaGenerationConnectionState | null;
  arenaGenerationCancellationRequestId: string | null;
  isRedoingUpdates: boolean;
  /** 权威角色更新与本地 repair 共用的进程内写入锁。 */
  isCombatantMutationPending: boolean;
  isMatching: 'character' | 'scenario' | null;
  loadingPreset: string | null;
  userProviderConfig: UserAIProviderConfig | null;

  setBattleMode: (mode: BattleMode) => void;
  setGenerationMode: (mode: GenerationMode) => void;
  setReportFormat: (format: 'markdown' | 'web') => void;
  setWebPackageRef: (ref: import('@mahoshojo/contracts/web-package').WebPackageRef | null) => void;
  setResultWebPackage: (artifact: import('@mahoshojo/contracts/web-package').WebPackageArtifact | null) => void;
  setResultReportFormat: (format: 'markdown' | 'web') => void;
  setResultWebReady: (ready: boolean) => void;
  setArenaFreeRankingEnabled: (enabled: boolean) => void;
  setStrictRandomMatchEnabled: (enabled: boolean) => void;
  setIsStreaming: (state: boolean) => void;
  setStreamingMarkdown: (markdown: string | null) => void;
  setStreamReporterInfo: (info: NewsReport['reporterInfo'] | null) => void;
  setStreamUserGuidance: (guidance: string | null) => void;
  setStreamCharacterGuidances: (guidances: NonNullable<NewsReport['characterGuidances']> | null) => void;
  setStreamAiUsage: (usage: NewsReport['aiUsage'] | null) => void;
  setStreamAiModel: (model: string | null) => void;
  setStreamNarrativeHistoryReadCount: (count: number | null) => void;
  setStreamReasoning: (reasoning: AIReasoningEnvelope | null) => void;
  setStreamUpdateMetaDebug: (debug: StreamUpdateMetaDebug | null) => void;
  setStreamSoftTimeoutWarning: (warning: string | null) => void;
  setLatestAiImpacts: (impacts: BattleAiImpact[] | null) => void;
  setStoryLength: (length: StoryLengthOption) => void;
  setCustomStoryLength: (length: string) => void;
  setSelectedLanguage: (language: string) => void;
  setLastGenerationId: (generationId: string | null) => void;
  setLastGenerationRepairContext: (context: ArenaGenerationRepairContext | null) => void;
  setRepairAppliedGenerationId: (generationId: string | null) => void;
  updateSettings: (settings: Partial<BattleSettings>) => void;

  addCombatant: (combatant: Combatant) => void;
  removeCombatant: (identifier: CombatantIdentifier) => void;
  setCombatants: (combatants: Combatant[]) => void;
  moveCombatant: (fromIndex: number, toIndex: number) => void;
  clearCombatants: () => void;
  /** 调整角色所属分队；teamId 为 null/0 代表未分队。identifier 支持角色 filename 或占位符 id。 */
  updateCombatantTeam: (identifier: CombatantIdentifier, teamId: number | null) => void;
  updateCombatantCharacterGuidance: (identifier: CombatantIdentifier, guidance: string) => void;

  /** 新建分队并返回分队 id。 */
  addTeam: (name?: string) => number;
  removeTeam: (teamId: number) => void;
  renameTeam: (teamId: number, name: string) => void;
  toggleTeamCollapsed: (teamId: number) => void;

  setScenario: (scenario: ScenarioState) => void;
  clearScenario: () => void;

  addAuxScenario: (scenario: AuxiliaryScenarioState) => void;
  removeAuxScenario: (id: string) => void;
  moveAuxScenario: (fromIndex: number, toIndex: number) => void;
  clearAuxScenarios: () => void;
  setAuxScenarios: (scenarios: AuxiliaryScenarioState[]) => void;

  addMaterial: (material: ArenaMaterialState) => void;
  removeMaterial: (id: string) => void;
  moveMaterial: (fromIndex: number, toIndex: number) => void;
  clearMaterials: () => void;
  setMaterials: (materials: ArenaMaterialState[]) => void;

  setAdjudicationEvents: (events: AdjudicatorEvent[]) => void;
  appendAdjudicationEvents: (events: AdjudicatorEvent[], sourceKey?: string | null) => void;
  removeAdjudicationEventsBySource: (sourceKey: string) => void;
  clearAdjudicationEvents: () => void;
  setAdjudicationResults: (results: AdjudicationResult[] | null) => void;

  setNewsReport: (report: NewsReport | null) => void;
  setUpdatedCombatants: (list: UpdatedCombatantData[]) => void;

  setError: (message: string | null) => void;
  setIsGenerating: (state: boolean) => void;
  setArenaGenerationConnectionState: (state: ArenaGenerationConnectionState | null) => void;
  setIsRedoingUpdates: (state: boolean) => void;
  tryBeginCombatantMutation: () => boolean;
  endCombatantMutation: () => void;
  setIsMatching: (target: 'character' | 'scenario' | null) => void;
  setLoadingPreset: (filename: string | null) => void;
  setUserProviderConfig: (config: UserAIProviderConfig | null) => void;

  addQuestionnaireSelection: (selection: QuestionnaireSelection) => void;
  removeQuestionnaireSelection: (selectionId: string) => void;
  setQuestionnaireSelections: (selections: QuestionnaireSelection[]) => void;
  toggleQuestionnaireSelectionLore: (selectionId: string, enabled: boolean) => void;
}
