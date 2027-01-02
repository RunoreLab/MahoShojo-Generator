export type BattleStoryChapterPlanSource = 'user' | 'scenario';
export type BattleStoryDraftChapterPlanMode = 'auto' | 'none' | 'custom';

export type BattleStoryChapterPlan = {
  totalChapters: number;
  source: BattleStoryChapterPlanSource;
  locked: boolean;
};

export type BattleStoryChapterPlanLimit = Pick<BattleStoryChapterPlan, 'totalChapters'>;

export type BattleStoryPromptChapterPlanState = {
  totalChapters: number;
  currentChapterIndex: number;
  isFinalChapter: boolean;
  remainingChaptersIncludingCurrent: number;
  remainingChaptersAfterCurrent: number;
  positionLabel: string;
};

const MIN_TOTAL_CHAPTERS = 1;
export const BATTLE_STORY_MAX_TOTAL_CHAPTERS = 20;

const isRecord = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
);

const normalizeScenarioTotalChapters = (value: unknown): number | null => {
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.floor(value) !== value) {
    return null;
  }
  return value >= MIN_TOTAL_CHAPTERS && value <= BATTLE_STORY_MAX_TOTAL_CHAPTERS ? value : null;
};

const readScenarioPlan = (
  value: unknown,
): { totalChapters: number; planMode: 'suggested' | 'fixed' } | null => {
  if (!isRecord(value) || !isRecord(value._battle_story)) return null;
  const battleStory = value._battle_story;
  const totalChapters = normalizeScenarioTotalChapters(battleStory['total_chapters']);
  const planMode = battleStory['plan_mode'] === 'fixed'
    ? 'fixed'
    : battleStory['plan_mode'] === 'suggested' || battleStory['plan_mode'] === undefined
      ? 'suggested'
      : null;
  return totalChapters && planMode ? { totalChapters, planMode } : null;
};

export const normalizeBattleStoryTotalChapters = (value: unknown): number | null => {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    return normalizeScenarioTotalChapters(Number(trimmed));
  }
  return normalizeScenarioTotalChapters(value);
};

export const normalizeBattleStoryChapterPlan = (
  value: unknown,
): BattleStoryChapterPlan | null => {
  if (!isRecord(value)) return null;
  const totalChapters = normalizeBattleStoryTotalChapters(value.totalChapters);
  if (!totalChapters) return null;
  const source = value.source === 'scenario'
    ? 'scenario'
    : value.source === 'user'
      ? 'user'
      : null;
  return source ? { totalChapters, source, locked: value.locked === true } : null;
};

const resolvePlanTotal = (value: unknown): number | null => {
  const plan = normalizeBattleStoryChapterPlan(value);
  if (plan) return plan.totalChapters;
  return isRecord(value) ? normalizeBattleStoryTotalChapters(value.totalChapters) : null;
};

export const resolveBattleStoryInitialChapterPlan = (input: {
  scenario: unknown;
  userSelectionMode?: BattleStoryDraftChapterPlanMode;
  userDesiredTotalChapters?: unknown;
}): BattleStoryChapterPlan | null => {
  const scenarioPlan = readScenarioPlan(input.scenario);
  if (scenarioPlan?.planMode === 'fixed') {
    return { totalChapters: scenarioPlan.totalChapters, source: 'scenario', locked: true };
  }
  if (input.userSelectionMode === 'custom') {
    const totalChapters = normalizeBattleStoryTotalChapters(input.userDesiredTotalChapters);
    return totalChapters ? { totalChapters, source: 'user', locked: false } : null;
  }
  if (input.userSelectionMode === 'none') return null;
  return scenarioPlan?.planMode === 'suggested'
    ? { totalChapters: scenarioPlan.totalChapters, source: 'scenario', locked: false }
    : null;
};

export const resolveBattleStoryPromptChapterPlanState = (input: {
  chapterPlan?: BattleStoryChapterPlan | BattleStoryChapterPlanLimit | null;
  chapterIndex?: number;
}): BattleStoryPromptChapterPlanState | null => {
  const totalChapters = resolvePlanTotal(input.chapterPlan);
  const chapterIndex = typeof input.chapterIndex === 'number'
    ? Math.max(1, Math.floor(input.chapterIndex))
    : null;
  if (!totalChapters || !chapterIndex) return null;
  const isFinalChapter = chapterIndex >= totalChapters;
  return {
    totalChapters,
    currentChapterIndex: chapterIndex,
    isFinalChapter,
    remainingChaptersIncludingCurrent: Math.max(1, totalChapters - chapterIndex + 1),
    remainingChaptersAfterCurrent: Math.max(0, totalChapters - chapterIndex),
    positionLabel: totalChapters === 1
      ? '单章完结'
      : isFinalChapter
        ? '终章'
        : chapterIndex === 1
          ? '开篇章'
          : chapterIndex === totalChapters - 1
            ? '终局前章'
            : '中段推进章',
  };
};

export const isBattleStoryChapterPlanLimitReached = (input: {
  chapterPlan?: BattleStoryChapterPlan | null;
  completedChapterCount: number;
}): boolean => {
  const totalChapters = resolvePlanTotal(input.chapterPlan);
  return totalChapters
    ? Math.max(0, Math.floor(input.completedChapterCount)) >= totalChapters
    : false;
};

export const willBattleStoryChapterExceedPlan = (input: {
  chapterPlan?: BattleStoryChapterPlan | BattleStoryChapterPlanLimit | null;
  nextChapterIndex: number;
}): boolean => {
  const totalChapters = resolvePlanTotal(input.chapterPlan);
  return totalChapters
    ? Math.max(1, Math.floor(input.nextChapterIndex)) > totalChapters
    : false;
};

export const formatBattleStoryChapterProgress = (input: {
  completedChapterCount: number;
  chapterPlan?: BattleStoryChapterPlan | null;
}): string => {
  const plan = normalizeBattleStoryChapterPlan(input.chapterPlan);
  const completed = Math.max(0, Math.floor(input.completedChapterCount));
  return plan
    ? `${Math.min(completed, plan.totalChapters)} / ${plan.totalChapters}`
    : `${completed} 章`;
};

export const formatBattleStoryChapterPlanSource = (
  chapterPlan?: BattleStoryChapterPlan | null,
): string | null => {
  const plan = normalizeBattleStoryChapterPlan(chapterPlan);
  if (!plan) return null;
  return plan.source === 'scenario'
    ? plan.locked ? '情景卡固定' : '情景卡建议'
    : '用户设置';
};
