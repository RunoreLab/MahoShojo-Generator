'use client';

import {
  buildCompletedBattleStoryBranchRecords,
  resolveAnchoredSummaryState,
  resolveBattleStoryChapterOutputCombatants as resolveChapterOutputCombatants,
} from '@mahoshojo/domain/arena-story-branch';

import {
  buildCompletedBattleStoryTailRewriteRecords,
  resolveBattleStoryChapterInputCombatants as resolveChapterInputCombatants,
} from '@mahoshojo/domain/arena-story-tail-rewrite';

import { buildCompletedBattleStoryMiddleRewriteRecords } from '@mahoshojo/domain/arena-story-middle-rewrite';

import { canResolveBattleStoryRoles, type BattleStoryCompletedOutput } from '@mahoshojo/domain/arena-story-completed-output';
import { resolveWebBattleStoryRoles, type WebBattleStoryRoleResult } from '../utils/battleStoryRoleResolution';

import { advanceBattleStorySaveEvidence, type BattleStorySaveEvidence, buildCompletedBattleStoryCommit, captureBattleStoryCommitExpected, digestBattleStoryCommitValue, createBattleStoryCommitReceipt, freezeBattleStoryCommit } from '@mahoshojo/domain/arena-story-commit';

import { findInvalidAdjudication } from '@mahoshojo/domain/adjudicator-normalize';
import { focusAdjudicationEvent } from '@mahoshojo/ui-web/arena';
import { useGeneratedResultAutoScroll } from '@mahoshojo/ui-web/details-controls';
import { createBattleStorySessionReader, type BattleStorySessionReader } from '@mahoshojo/ui-web/arena-story-session-read';
import { formatBattleStoryDisplayTitle } from '@mahoshojo/ui-web/arena-story-session';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { buildCustomProviderRequestPayload } from '@/lib/ai/custom-provider';
import {
  commitCompletedBattleStoryMiddleRewrite,
  captureBattleStoryMiddleRewriteExpected,
  createBattleStoryMiddleRewriteReceipt,
  getBattleStoryMiddleRewriteOperationReceipt,
  type WebBattleStoryMiddleRewriteCommit,
  readBattleStorySource,
  buildBattleStoryTruncationCommit,
  commitBattleStoryTruncation,
  type WebBattleStoryTruncationCommit,
  type WebBattleStorySource,
  commitCompletedBattleStoryTailRewrite,
  readBattleStoryTailRewriteSource,
  captureBattleStoryTailRewriteExpected,
  createBattleStoryTailRewriteReceipt,
  getBattleStoryTailRewriteOperationReceipt,
  type WebBattleStoryTailRewriteCommit,
  commitCompletedBattleStoryBranch,
  readBattleStoryBranchSource,
  captureBattleStoryBranchExpected,
  createBattleStoryBranchReceipt,
  getBattleStoryBranchOperationReceipt,
  type WebBattleStoryBranchCommit,
  commitCompletedBattleStoryChapter,
  getBattleStoryOperationReceipt,
  BattleStoryCommitConflictError,
  BattleStoryCommitNotSavedError,
  type WebBattleStoryCompletedCommit,
  createBattleStoryCheckpointRecord,
  createBattleStorySessionRecord,
  deleteBattleStorySession,
  BattleStoryDeleteNotWrittenError,
  getBattleStorySession,
  listBattleStoryChaptersBySession,
  listBattleStoryCheckpointsBySession,
  listBattleStorySessions,
  updateBattleStorySession,
} from '@/lib/ai-session/battle-story/storage';
import { buildBattleStoryDeterministicDigest } from '@/lib/ai-session/battle-story/digest';
import {
  BattleStoryDraftChapterPlanMode,
  formatBattleStoryChapterPlanSource,
  formatBattleStoryChapterProgress,
  isBattleStoryChapterPlanLimitReached,
  normalizeBattleStoryTotalChapters,
  resolveBattleStoryInitialChapterPlan,
  willBattleStoryChapterExceedPlan,
} from '@/lib/ai-session/battle-story/plan';
import type {
  BattleStoryCheckpointRecord,
  BattleStoryChapterPlan,
  BattleStoryChapterCardSnapshot,
  BattleStoryChapterRecord,
  BattleStoryCharacterGuidance,
  BattleStoryDeterministicDigest,
  BattleStorySessionAction,
  BattleStorySessionRecord,
  BattleStorySessionSeed,
  BattleStorySessionSource,
} from '@/lib/ai-session/battle-story/types';
import { authStorage } from '@/lib/auth';
import { getAuthSnapshot, subscribeAuthSnapshot } from '@/lib/auth-client-store';
import { randomUUID, secureRandomUUID } from '@/lib/crypto';
import { useGenerationApiIntentLatch } from '@/lib/use-generation-api-intent-latch';
import { buildGenerationApiHeaders } from '@/lib/hono-api-client';
import { readJsonOrTextFromResponse, resolveApiErrorMessage } from '@/lib/client/apiError';
import { formatHttpErrorMessage } from '@/lib/client/httpError';
import { downloadBlob } from '@/lib/client/blobUrl';
import { useProviderModeCooldown } from '@/lib/cooldown';
import {
  ARENA_GENERATION_ACTOR_TOKEN_HEADER,
  ARENA_GENERATION_ACTOR_TOKEN_KEY,
  captureArenaGenerationActorToken,
  withArenaGenerationActorToken,
} from '@/lib/arena/resumable-generation-client';
import {
  buildArenaReconciliationRetryPayload,
  type ArenaReconciliationRetryCombatant,
} from '@/lib/arena/reconciliation-retry';
import { readScenarioBattleStoryConfig } from '@mahoshojo/domain/scenario-battle-story';
import { normalizeUsage } from '@/lib/arena/battle-report-log-utils';
import { readTextAndReasoningStreamFromResponse } from '@/lib/stream/read-text-and-reasoning-stream';
import { STREAM_ABORT_REASON_USER } from '@/lib/stream/abort';
import { buildStreamSoftTimeoutMessage } from '@/lib/stream/timeout';

import { useBattleStore } from '../stores/useBattleStore';
import { BattleStoreState, Combatant, CombatantData } from '../types';
import { useBattleActions } from './useBattleActions';
import {
  BATTLE_STORY_SUMMARY_REFRESH_MIN_INTERVAL_MS,
  buildBattleStoryBranchLabel,
  buildBattleStoryExportMarkdown,
  buildBattleStorySessionSeedSnapshot,
  cloneBattleStoryActiveChaptersForNewSession,
  cloneBattleStoryCheckpointsForNewSession,
  parseBattleStoryStreamMetaHeader,
  resolveBattleStoryRequestCooldownMs,
  resolveBattleStorySummaryRefreshPlan,
} from '../utils/battleStorySession';
import {
  ARENA_PROVIDER_COOLDOWN_BASE_KEY,
  resolveArenaProviderCooldownConfig,
} from '../utils/providerCooldown';

const ACTIVE_SESSION_STORAGE_KEY = 'arena.battleStory.activeSessionId';
const PENDING_CHAPTER_PLAN_STORAGE_KEY = 'arena.battleStory.pendingChapterPlan.v1';
const SUMMARY_REFRESH_MIN_PENDING_CHAPTERS = 3;
type PendingCompletedChapter = ({ kind: 'linear'; commit: WebBattleStoryCompletedCommit }
  | { kind: 'branch'; commit: WebBattleStoryBranchCommit }
  | { kind: 'tail-rewrite'; commit: WebBattleStoryTailRewriteCommit }
  | { kind: 'middle-rewrite'; commit: WebBattleStoryMiddleRewriteCommit }) & {
  chapters: BattleStoryChapterRecord[];
  warning?: string;
  saveEvidence?: BattleStorySaveEvidence;
  requiresNewSession?: boolean;
  selectionEpoch?: number;
};

type CompletedStoryGeneration = {
  markdown: string;
  reportJson: Record<string, unknown>;
  digest: BattleStoryDeterministicDigest;
  chapterIndex: number;
  generationId: string | null;
  cardSnapshot: BattleStoryChapterCardSnapshot | null;
  nextWorkingCombatants: Array<Record<string, unknown>>;
  warning?: string;
  selectionEpoch: number;
};
type PendingRoleOutcome = BattleStoryCompletedOutput<CompletedStoryGeneration> & {
  source: BattleStorySessionSource;
  action: BattleStorySessionAction;
  roleBusy: boolean;
  contextCurrent: boolean;
  legacySaveState?: 'saving' | 'unknown';
  resolveRoles: () => Promise<WebBattleStoryRoleResult>;
  isActorCurrent: () => boolean;
  settle: (value: CompletedStoryGeneration | { aborted: true }) => void;
};

const normalizeErrorMessage = (error: unknown, fallback: string): string => {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  return fallback;
};

const readLocalStorageString = (key: string): string | null => {
  if (typeof window === 'undefined') return null;
  try {
    const value = window.localStorage.getItem(key);
    return value && value.trim() ? value.trim() : null;
  } catch {
    return null;
  }
};

const writeLocalStorageString = (key: string, value: string | null): void => {
  if (typeof window === 'undefined') return;
  try {
    if (!value) {
      window.localStorage.removeItem(key);
      return;
    }
    window.localStorage.setItem(key, value);
  } catch {
    // ignore
  }
};

const parsePendingChapterPlanPreference = (
  raw: string | null
): { mode: BattleStoryDraftChapterPlanMode; totalChaptersInput: string } => {
  if (!raw) {
    return {
      mode: 'auto',
      totalChaptersInput: '',
    };
  }

  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const mode =
      parsed.mode === 'none'
        ? 'none'
        : parsed.mode === 'custom'
          ? 'custom'
          : 'auto';
    const totalChaptersInput =
      typeof parsed.totalChaptersInput === 'string' ? parsed.totalChaptersInput : '';
    return { mode, totalChaptersInput };
  } catch {
    return {
      mode: 'auto',
      totalChaptersInput: '',
    };
  }
};

const toReadableCombatants = (combatants: Combatant[]): CombatantData[] => {
  return combatants.filter((item): item is CombatantData => 'data' in item);
};

const readRetryAfterMs = (response: Response, fallbackMs = 15_000): number => {
  const raw = response.headers.get('retry-after');
  if (!raw) return fallbackMs;
  const seconds = Number.parseInt(raw, 10);
  if (!Number.isFinite(seconds) || seconds <= 0) return fallbackMs;
  return seconds * 1000;
};

const buildProviderSource = (
  currentSource: BattleStorySessionSource,
  customProviderPayload: ReturnType<typeof buildCustomProviderRequestPayload>
): BattleStorySessionSource => {
  if (!customProviderPayload) {
    return {
      ...currentSource,
      providerMode: 'system',
      providerId: 'system',
      modelId: undefined,
    };
  }

  return {
    ...currentSource,
    providerMode: customProviderPayload.providerId === 'system' ? 'system' : 'custom',
    providerId: customProviderPayload.providerId,
    modelId: customProviderPayload.modelId ?? undefined,
  };
};

const buildChapterRequestWindow = (chapters: BattleStoryChapterRecord[]) => {
  return chapters
    .filter((chapter) => chapter.status !== 'superseded')
    .sort((left, right) => left.index - right.index)
    .slice(-12)
    .map((chapter) => ({
      id: chapter.id,
      index: chapter.index,
      title: chapter.title,
      markdown: chapter.markdown,
      deterministicDigest: chapter.deterministicDigest,
    }));
};

const sortBattleStoryChapters = (chapters: BattleStoryChapterRecord[]): BattleStoryChapterRecord[] =>
  [...chapters].sort((left, right) => left.index - right.index);

const getActiveBattleStoryChapters = (chapters: BattleStoryChapterRecord[]): BattleStoryChapterRecord[] =>
  sortBattleStoryChapters(chapters.filter((chapter) => chapter.status !== 'superseded'));

const getLatestBattleStoryChapter = (chapters: BattleStoryChapterRecord[]): BattleStoryChapterRecord | null =>
  [...chapters].sort((left, right) => right.index - left.index)[0] ?? null;

const sortBattleStoryCheckpoints = (
  checkpoints: BattleStoryCheckpointRecord[]
): BattleStoryCheckpointRecord[] => [...checkpoints].sort((left, right) => left.boundaryIndex - right.boundaryIndex);

const getBattleStoryCheckpointForBoundary = (
  checkpoints: BattleStoryCheckpointRecord[],
  boundaryIndex: number
): BattleStoryCheckpointRecord | null =>
  checkpoints.find((checkpoint) => checkpoint.boundaryIndex === boundaryIndex) ?? null;

const buildAnchoredChapterRequestWindow = (
  chapters: BattleStoryChapterRecord[],
  maxChapterIndex: number
) => buildChapterRequestWindow(chapters.filter((chapter) => chapter.index <= maxChapterIndex));

const isFatalStatus = (status: number): boolean => {
  return status >= 500 || status === 429 || status === 401 || status === 403;
};

const readStringField = (record: Record<string, unknown> | null, key: string): string | null => {
  const value = record?.[key];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
};

const readNumberField = (record: Record<string, unknown> | null, key: string): number | null => {
  const value = record?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
};

const extractChapterGuidancesFromWorkingCombatants = (
  workingCombatants: Array<Record<string, unknown>>
): BattleStoryCharacterGuidance[] | null => {
  const normalized = workingCombatants
    .map((combatant) => {
      const data = combatant.data && typeof combatant.data === 'object'
        ? (combatant.data as Record<string, unknown>)
        : null;
      const characterName =
        (typeof data?.codename === 'string' && data.codename.trim() ? data.codename.trim() : '') ||
        (typeof data?.name === 'string' && data.name.trim() ? data.name.trim() : '');
      const guidance =
        typeof combatant.characterGuidance === 'string' && combatant.characterGuidance.trim()
          ? combatant.characterGuidance.trim()
          : '';
      if (!characterName || !guidance) return null;
      return { characterName, guidance };
    })
    .filter((item): item is BattleStoryCharacterGuidance => Boolean(item));

  return normalized.length > 0 ? normalized : null;
};

export function useBattleStorySession() {
  const generationDispatchGuardRef = useRef<{ isCurrent: () => boolean; blocked: boolean } | null>(null);
  const generationApiIntentLatch = useGenerationApiIntentLatch({
    // This owner already prepares the complete auth headers for the frozen actor.
    // The generic dispatcher must not supplement them with a later account's headers.
    auth: { getAuthHeader: async () => null, getActivityHeaders: async () => ({}) },
    fetcher: async (url, init) => {
      const guard = generationDispatchGuardRef.current;
      if (!guard?.isCurrent()) {
        if (guard) guard.blocked = true;
        throw new Error('登录身份已变化，本次未发起生成。');
      }
      return fetch(url, init);
    },
  });
  const useBattleSelector = <T,>(selector: (state: BattleStoreState) => T) => useBattleStore(selector);
  const combatants = useBattleSelector((state) => state.combatants);
  const battleMode = useBattleSelector((state) => state.battleMode);
  const scenario = useBattleSelector((state) => state.scenario);
  const userProviderConfig = useBattleSelector((state) => state.userProviderConfig);
  const { handleResolveRandomPlaceholders } = useBattleActions();

  const [isReady, setIsReady] = useState(false);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [sessions, setSessions] = useState<BattleStorySessionRecord[]>([]);
  const [activeSession, setActiveSession] = useState<BattleStorySessionRecord | null>(null);
  const [chapters, setChapters] = useState<BattleStoryChapterRecord[]>([]);
  const [checkpoints, setCheckpoints] = useState<BattleStoryCheckpointRecord[]>([]);
  const [pendingStartSession, setPendingStartSession] = useState<BattleStorySessionRecord | null>(null);
  const [pendingCompletedChapter, setPendingCompletedChapter] = useState<PendingCompletedChapter | null>(null);
  const [isSavingChapter, setIsSavingChapter] = useState(false);
  const [unreadSavedSessionId, setUnreadSavedSessionId] = useState<string | null>(null);
  const pendingCompletedChapterRef = useRef<PendingCompletedChapter | null>(null);
  const chapterOperationBusyRef = useRef(false);
  const [pendingRoleOutcome, setPendingRoleOutcome] = useState<PendingRoleOutcome | null>(null);
  const pendingRoleOutcomeRef = useRef<PendingRoleOutcome | null>(null);
  const viewEpochRef = useRef(0);
  const mountedRef = useRef(true);
  const actorEpochRef = useRef(0);
  const legacyDeletionCountRef = useRef(0);
  const [selectedChapterId, setSelectedChapterId] = useState<string | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [generatingAction, setGeneratingAction] = useState<BattleStorySessionAction | null>(null);
  const [streamingMarkdown, setStreamingMarkdown] = useState('');
  const [truncatedChapterText, setTruncatedChapterText] = useState('');
  const resultSectionRef = useRef<HTMLDivElement | null>(null);
  const beginResultNavigation = useGeneratedResultAutoScroll(resultSectionRef);
  const [streamSoftTimeoutWarning, setStreamSoftTimeoutWarning] = useState<string | null>(null);
  const [streamCardSnapshot, setStreamCardSnapshot] = useState<BattleStoryChapterCardSnapshot | null>(null);
  const [streamChapterIndex, setStreamChapterIndex] = useState<number | null>(null);
  const [isRefreshingSummary, setIsRefreshingSummary] = useState(false);
  const [isDeletingSession, setIsDeletingSession] = useState(false);
  const [chapterDeletionNotice, setChapterDeletionNotice] = useState<string | null>(null);
  const [chapterDeletionPending, setChapterDeletionPending] = useState(false);
  const [chapterDeletionBusy, setChapterDeletionBusy] = useState(false);
  const chapterDeletionRef = useRef<{
    commit: WebBattleStoryTruncationCommit;
    source: WebBattleStorySource;
    outcome: 'unknown' | 'committed';
    observed: boolean;
    busy: boolean;
  } | null>(null);
  const [deleteSessionTarget, setDeleteSessionTarget] = useState<BattleStorySessionRecord | null>(null);
  const [deleteSessionPreparing, setDeleteSessionPreparing] = useState(false);
  const [deleteSessionBusy, setDeleteSessionBusy] = useState(false);
  const [deleteSessionDialogOpen, setDeleteSessionDialogOpen] = useState(false);
  const [deleteSessionNotice, setDeleteSessionNotice] = useState<string | null>(null);
  const [deleteSessionMode, setDeleteSessionMode] = useState<'confirm' | 'unknown'>('confirm');
  const [deleteSessionMessage, setDeleteSessionMessage] = useState<string | null>(null);
  const deleteSessionRef = useRef<{
    session: BattleStorySessionRecord | null;
    busy: boolean;
    reserved: boolean;
    mode: 'confirm' | 'unknown';
    reloadSelection?: (id: string | null) => Promise<boolean>;
  } | null>(null);
  const [draftChapterPlanMode, setDraftChapterPlanMode] = useState<BattleStoryDraftChapterPlanMode>('auto');
  const [draftChapterPlanInput, setDraftChapterPlanInput] = useState('');

  const activeSessionRef = useRef<BattleStorySessionRecord | null>(null);
  const chaptersRef = useRef<BattleStoryChapterRecord[]>([]);
  const checkpointsRef = useRef<BattleStoryCheckpointRecord[]>([]);
  const sessionReaderRef = useRef<BattleStorySessionReader<BattleStorySessionRecord> | null>(null);
  const summaryRetryAtRef = useRef<Record<string, number>>({});
  const generationAbortControllerRef = useRef<AbortController | null>(null);

  const customProviderPayload = useMemo(
    () => buildCustomProviderRequestPayload(userProviderConfig),
    [userProviderConfig]
  );
  const providerCooldownConfig = useMemo(
    () => resolveArenaProviderCooldownConfig(userProviderConfig),
    [userProviderConfig]
  );
  const { currentMode: providerCooldownMode } = providerCooldownConfig;
  const cooldownMs =
    providerCooldownMode === 'custom'
      ? providerCooldownConfig.customDurationMs
      : providerCooldownConfig.systemDurationMs;
  const { isCooldown, remainingTime, startCooldown, otherRemainingTime } = useProviderModeCooldown({
    baseKey: ARENA_PROVIDER_COOLDOWN_BASE_KEY,
    ...providerCooldownConfig,
  });

  useEffect(() => {
    activeSessionRef.current = activeSession;
  }, [activeSession]);

  useEffect(() => {
    chaptersRef.current = chapters;
  }, [chapters]);

  useEffect(() => {
    checkpointsRef.current = checkpoints;
  }, [checkpoints]);

  useEffect(() => {
    const persisted = parsePendingChapterPlanPreference(
      readLocalStorageString(PENDING_CHAPTER_PLAN_STORAGE_KEY)
    );
    setDraftChapterPlanMode(persisted.mode);
    setDraftChapterPlanInput(persisted.totalChaptersInput);
  }, []);

  useEffect(() => {
    writeLocalStorageString(
      PENDING_CHAPTER_PLAN_STORAGE_KEY,
      JSON.stringify({
        mode: draftChapterPlanMode,
        totalChaptersInput: draftChapterPlanInput,
      })
    );
  }, [draftChapterPlanInput, draftChapterPlanMode]);

  const latestActiveChapter = useMemo(() => {
    return getLatestBattleStoryChapter(getActiveBattleStoryChapters(chapters));
  }, [chapters]);

  const selectedChapter = useMemo(() => {
    if (!selectedChapterId) return latestActiveChapter;
    return chapters.find((chapter) => chapter.id === selectedChapterId) ?? latestActiveChapter;
  }, [chapters, latestActiveChapter, selectedChapterId]);

  const displayActiveSession = pendingStartSession ?? activeSession;
  const displayChapters = pendingStartSession ? [] : chapters;
  const displayCheckpoints = useMemo(
    () => (pendingStartSession ? [] : checkpoints),
    [checkpoints, pendingStartSession]
  );
  const displayLatestActiveChapter = pendingStartSession ? null : latestActiveChapter;
  const displaySelectedChapter = pendingStartSession ? null : selectedChapter;
  const selectedChapterIsLatest = Boolean(
    displaySelectedChapter && displayLatestActiveChapter && displaySelectedChapter.id === displayLatestActiveChapter.id
  );
  const selectedChapterInputCheckpoint = useMemo(
    () =>
      displaySelectedChapter
        ? getBattleStoryCheckpointForBoundary(displayCheckpoints, Math.max(0, displaySelectedChapter.index - 1))
        : null,
    [displayCheckpoints, displaySelectedChapter]
  );
  const selectedChapterOutputCheckpoint = useMemo(
    () =>
      displaySelectedChapter
        ? getBattleStoryCheckpointForBoundary(displayCheckpoints, displaySelectedChapter.index)
        : null,
    [displayCheckpoints, displaySelectedChapter]
  );
  const scenarioChapterPlanConfig = useMemo(
    () => (battleMode === 'scenario' ? readScenarioBattleStoryConfig(scenario.content) : null),
    [battleMode, scenario.content]
  );
  const draftChapterPlan = useMemo(
    () =>
      resolveBattleStoryInitialChapterPlan({
        scenario: battleMode === 'scenario' ? scenario.content : null,
        userSelectionMode: draftChapterPlanMode,
        userDesiredTotalChapters: draftChapterPlanInput,
      }),
    [battleMode, draftChapterPlanInput, draftChapterPlanMode, scenario.content]
  );
  const draftChapterPlanInputError = useMemo(() => {
    if (scenarioChapterPlanConfig?.planMode === 'fixed') return null;
    if (draftChapterPlanMode !== 'custom') return null;
    return normalizeBattleStoryTotalChapters(draftChapterPlanInput)
      ? null
      : '章节规划总数需为 1-20 的整数。';
  }, [draftChapterPlanInput, draftChapterPlanMode, scenarioChapterPlanConfig?.planMode]);
  const activeChapterPlanSourceLabel = useMemo(
    () => formatBattleStoryChapterPlanSource(displayActiveSession?.chapterPlan),
    [displayActiveSession?.chapterPlan]
  );
  const activeChapterProgressText = useMemo(
    () =>
      formatBattleStoryChapterProgress({
        completedChapterCount: displayChapters.length,
        chapterPlan: displayActiveSession?.chapterPlan,
      }),
    [displayActiveSession?.chapterPlan, displayChapters.length]
  );
  const hasReachedActiveChapterPlanLimit = useMemo(
    () =>
      isBattleStoryChapterPlanLimitReached({
        chapterPlan: displayActiveSession?.chapterPlan,
        completedChapterCount: displayChapters.length,
      }),
    [displayActiveSession?.chapterPlan, displayChapters.length]
  );

  const arenaStartCheck = useMemo(() => {
    const minParticipants = battleMode === 'daily' || battleMode === 'scenario' ? 1 : 2;
    const totalCombatants = combatants.length;

    if (totalCombatants < minParticipants) {
      return {
        canStart: false,
        reason: `当前模式至少需要 ${minParticipants} 位有效角色。`,
      };
    }

    if (battleMode === 'scenario' && !scenario.content) {
      return {
        canStart: false,
        reason: '情景模式下需要先选择主情景。',
      };
    }

    if (userProviderConfig && userProviderConfig.providerId !== 'system' && !userProviderConfig.apiKey?.trim()) {
      return {
        canStart: false,
        reason: '当前已选择自定义 AI 供应商，但尚未填写 API Key。',
      };
    }

    return {
      canStart: true,
      reason: null,
    };
  }, [battleMode, combatants, scenario.content, userProviderConfig]);
  const startSessionCheck = useMemo(() => {
    if (!arenaStartCheck.canStart) {
      return arenaStartCheck;
    }
    if (draftChapterPlanInputError) {
      return {
        canStart: false,
        reason: draftChapterPlanInputError,
      };
    }
    return {
      canStart: true,
      reason: null,
    };
  }, [arenaStartCheck, draftChapterPlanInputError]);
  const continueDisabledReason = useMemo(() => {
    if (!displayActiveSession) return '请先选择或创建会话';
    if (!displayLatestActiveChapter) return '请先生成首章';
    if (hasReachedActiveChapterPlanLimit) {
      return `该会话已达到计划章节上限（共 ${displayActiveSession.chapterPlan?.totalChapters} 章）`;
    }
    return null;
  }, [displayActiveSession, displayLatestActiveChapter, hasReachedActiveChapterPlanLimit]);
  const branchDisabledReason = useMemo(() => {
    if (!displayActiveSession) return '请先选择或创建会话';
    if (!displayLatestActiveChapter) return '请先生成首章';
    if (hasReachedActiveChapterPlanLimit) {
      return `该会话已达到计划章节上限（共 ${displayActiveSession.chapterPlan?.totalChapters} 章）`;
    }
    return null;
  }, [displayActiveSession, displayLatestActiveChapter, hasReachedActiveChapterPlanLimit]);
  const selectedBranchDisabledReason = useMemo(() => {
    if (!displayActiveSession) return '请先选择或创建会话';
    if (!displaySelectedChapter) return '请先选择章节';
    if (
      willBattleStoryChapterExceedPlan({
        chapterPlan: displayActiveSession.chapterPlan,
        nextChapterIndex: displaySelectedChapter.index + 1,
      })
    ) {
      return `该章节之后已达到计划章节上限（共 ${displayActiveSession.chapterPlan?.totalChapters} 章）`;
    }
    if (!selectedChapterIsLatest && !selectedChapterOutputCheckpoint) {
      return '该章节缺少“章末状态”快照，暂不支持从这里创建分支。';
    }
    return null;
  }, [displayActiveSession, displaySelectedChapter, selectedChapterIsLatest, selectedChapterOutputCheckpoint]);
  const selectedRewriteDisabledReason = useMemo(() => {
    if (!displayActiveSession) return '请先选择或创建会话';
    if (!displaySelectedChapter) return '请先选择章节';
    if (!selectedChapterIsLatest && !selectedChapterInputCheckpoint) {
      return '该章节缺少“章前输入状态”快照，暂不支持从这里重写。';
    }
    return null;
  }, [displayActiveSession, displaySelectedChapter, selectedChapterInputCheckpoint, selectedChapterIsLatest]);
  const selectedDeleteDisabledReason = useMemo(() => {
    if (!displayActiveSession) return '请先选择或创建会话';
    if (!displaySelectedChapter) return '请先选择章节';
    if (!selectedChapterIsLatest && !selectedChapterInputCheckpoint) {
      return '该章节缺少“回退状态”快照，暂不支持从这里删除。';
    }
    return null;
  }, [displayActiveSession, displaySelectedChapter, selectedChapterInputCheckpoint, selectedChapterIsLatest]);

  const buildRequestHeaders = useCallback(
    async (acceptSse = false): Promise<Record<string, string>> => {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (acceptSse) {
        headers.Accept = 'text/event-stream';
      }

      return Object.fromEntries(await buildGenerationApiHeaders(authStorage, headers));
    },
    []
  );

  const refreshSessionList = useCallback(async () => {
    return sessionReaderRef.current?.refreshList() ?? null;
  }, []);

  const loadSession = useCallback(async (sessionId: string | null, onError?: (error: unknown) => void) => {
    await sessionReaderRef.current?.select(sessionId, onError);
  }, []);

  useEffect(() => {
    const reader = createBattleStorySessionReader({
      listSessions: listBattleStorySessions,
      getSession: getBattleStorySession,
      listChapters: listBattleStoryChaptersBySession,
      listCheckpoints: listBattleStoryCheckpointsBySession,
      readPreferredId: () => readLocalStorageString(ACTIVE_SESSION_STORAGE_KEY),
      writePreferredId: (id) => writeLocalStorageString(ACTIVE_SESSION_STORAGE_KEY, id),
    }, {
      list: setSessions,
      selection: (snapshot) => {
        setTruncatedChapterText('');
        setActiveSession(snapshot.session);
        setChapters(snapshot.chapters);
        setCheckpoints(snapshot.checkpoints);
        setSelectedChapterId(snapshot.selectedChapterId);
      },
    });
    sessionReaderRef.current = reader;
    void reader.restore({
      onError: (error) => setStorageError(normalizeErrorMessage(error, '读取本地连续战报会话失败。')),
      onReady: () => setIsReady(true),
    });
    return () => {
      reader.dispose();
      sessionReaderRef.current = null;
    };
  }, []);

  const refreshSummaryIfNeeded = useCallback(
    async (sessionRecord: BattleStorySessionRecord, chapterRecords: BattleStoryChapterRecord[]) => {
      const plan = resolveBattleStorySummaryRefreshPlan({
        session: sessionRecord,
        chapters: chapterRecords,
        minPendingChapters: SUMMARY_REFRESH_MIN_PENDING_CHAPTERS,
      });
      if (!plan) return;

      const now = Date.now();
      const retryAt = summaryRetryAtRef.current[sessionRecord.id] ?? 0;
      if (retryAt > now) return;
      summaryRetryAtRef.current[sessionRecord.id] = now + BATTLE_STORY_SUMMARY_REFRESH_MIN_INTERVAL_MS;

      try {
        setIsRefreshingSummary(true);
        const response = await fetch('/api/arena/session/refresh-summary', {
          method: 'POST',
          headers: await buildRequestHeaders(false),
          body: JSON.stringify({
            sessionId: sessionRecord.id,
            previousSummary: plan.previousSummary,
            language: sessionRecord.source.language,
            digests: plan.digests.map((digest) => ({
              chapterId: digest.chapterId,
              index: digest.index,
              chapterTitle: digest.chapterTitle,
              ...(digest.winner ? { winner: digest.winner } : {}),
              ...(digest.officialConclusion ? { officialConclusion: digest.officialConclusion } : {}),
              ...(digest.bodyExcerpt ? { bodyExcerpt: digest.bodyExcerpt } : {}),
              ...(digest.impactDigest ? { impactDigest: digest.impactDigest } : {}),
            })),
            ...(customProviderPayload ? { customProvider: customProviderPayload } : {}),
          }),
        });

        if (response.status === 429) {
          summaryRetryAtRef.current[sessionRecord.id] = Math.max(
            summaryRetryAtRef.current[sessionRecord.id] ?? 0,
            Date.now() + readRetryAfterMs(response, 15_000)
          );
          return;
        }

        if (!response.ok) {
          return;
        }

        const payload = (await response.json()) as {
          summary?: string;
          coveredChapterIds?: string[];
          fallback?: boolean;
        };
        const nextSummary = typeof payload.summary === 'string' ? payload.summary.trim() : '';
        if (!nextSummary) return;

        const updatedSession = await updateBattleStorySession(sessionRecord.id, (current) => ({
          ...current,
          sessionSummary: nextSummary,
          summaryMeta: {
            coveredUntilChapterIndex: plan.coveredUntilChapterIndex,
            coveredChapterIds:
              Array.isArray(payload.coveredChapterIds) && payload.coveredChapterIds.length > 0
                ? payload.coveredChapterIds
                : plan.digests.map((digest) => digest.chapterId),
            refreshedAt: Date.now(),
            mode: payload.fallback ? 'deterministic-fallback' : 'ai',
          },
          updatedAt: Date.now(),
        }), sessionRecord);

        // Patch only the still-matching displayed session, before any further async refresh.
        // A summary refresh must not reset the user's selected chapter to the current head.
        if (activeSessionRef.current?.id === updatedSession.id
          && digestBattleStoryCommitValue(activeSessionRef.current) === digestBattleStoryCommitValue(sessionRecord)) {
          setActiveSession(updatedSession);
        }
        await refreshSessionList();
      } catch {
        // 摘要刷新失败不阻断主流程
      } finally {
        setIsRefreshingSummary(false);
      }
    },
    [buildRequestHeaders, customProviderPayload, refreshSessionList]
  );

  const clearPendingRoleOutcome = useCallback(() => {
    pendingRoleOutcomeRef.current = null;
    setPendingRoleOutcome(null);
  }, []);

  const handleRetryStoryRoles = useCallback(async () => {
    const pending = pendingRoleOutcomeRef.current;
    if (!pending || !canResolveBattleStoryRoles({ ...pending, commitFrozen: Boolean(pendingCompletedChapterRef.current) })) return;
    const stillOwned = () => mountedRef.current && pendingRoleOutcomeRef.current === pending;
    if (!pending.isActorCurrent()) {
      pending.contextCurrent = false;
      pending.role = { status: 'unresolved', message: '登录身份已变化，本章仅可阅读或导出。' };
      setPendingRoleOutcome({ ...pending });
      return;
    }
    pending.roleBusy = true;
    setPendingRoleOutcome({ ...pending });
    try {
      const result = await pending.resolveRoles();
      if (!stillOwned()) return;
      if (!pending.isActorCurrent()) {
        pending.contextCurrent = false;
        throw new Error('登录身份已变化，本章仅可阅读或导出。');
      }
      pending.role = result.role;
      pending.settle({ ...pending.output, nextWorkingCombatants: result.workingCombatants, warning: result.warning });
    } catch (error) {
      if (stillOwned()) {
        if (!pending.isActorCurrent()) pending.contextCurrent = false;
        pending.role = { status: 'unresolved', message: normalizeErrorMessage(error, '角色同步结果未确认，完整正文仍保留。') };
      }
    } finally {
      if (stillOwned()) {
        pending.roleBusy = false;
        setPendingRoleOutcome({ ...pending });
      }
    }
  }, []);

  const handleKeepOriginalStoryRoles = useCallback(() => {
    const pending = pendingRoleOutcomeRef.current;
    if (!pending || !canResolveBattleStoryRoles({ ...pending, commitFrozen: Boolean(pendingCompletedChapterRef.current) })) return;
    if (!pending.isActorCurrent()) {
      pending.contextCurrent = false;
      pending.role = { status: 'unresolved', message: '登录身份已变化，本章仅可阅读或导出。' };
      setPendingRoleOutcome({ ...pending });
      return;
    }
    const warning = '⚠️ 本章按你的选择保留原角色状态。';
    pending.role = { status: 'user-kept-original', warning };
    setPendingRoleOutcome({ ...pending });
    pending.settle({ ...pending.output, warning });
  }, []);

  const handleExportCompletedOutput = useCallback(() => {
    const pending = pendingRoleOutcomeRef.current;
    if (!pending) return;
    downloadBlob(new Blob([pending.output.markdown], { type: 'text/markdown;charset=utf-8' }),
      `${pending.output.digest.chapterTitle || '已完成章节'}_${pending.legacySaveState === 'unknown' ? '保存待确认' : '未保存'}.md`);
  }, []);

  const handleDiscardCompletedOutput = useCallback(() => {
    const pending = pendingRoleOutcomeRef.current;
    if (!pending || (pending.roleBusy && pending.contextCurrent) || (pending.role.status !== 'unresolved' && chapterOperationBusyRef.current)) return;
    if (!window.confirm('丢弃尚未保存的章节？请先导出需要保留的正文。')) return;
    clearPendingRoleOutcome();
    pending.settle({ aborted: true });
    setPendingStartSession(null);
    setActionError(null);
  }, [clearPendingRoleOutcome]);

  useEffect(() => {
    mountedRef.current = true;
    const identity = () => { const auth = getAuthSnapshot(); return `${auth.user?.id ?? 'anonymous'}:${auth.authSource ?? ''}`; };
    let currentIdentity = identity();
    const detachActor = () => {
      setTruncatedChapterText('');
      actorEpochRef.current += 1;
      const pending = pendingRoleOutcomeRef.current;
      if (!pending || pending.role.status !== 'unresolved') return;
      pending.contextCurrent = false;
      pending.role = { status: 'unresolved', message: '登录身份已变化，本章仅可阅读或导出。' };
      setPendingRoleOutcome({ ...pending });
    };
    const unsubscribeAuth = subscribeAuthSnapshot(() => {
      const nextIdentity = identity();
      if (nextIdentity !== currentIdentity) { currentIdentity = nextIdentity; detachActor(); }
    });
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === 'mahoshojo_auth' || event.key === ARENA_GENERATION_ACTOR_TOKEN_KEY) detachActor();
    };
    window.addEventListener('storage', onStorage);
    return () => {
      unsubscribeAuth();
      window.removeEventListener('storage', onStorage);
      mountedRef.current = false;
      deleteSessionRef.current = null;
      generationAbortControllerRef.current?.abort(STREAM_ABORT_REASON_USER);
      const pending = pendingRoleOutcomeRef.current;
      pendingRoleOutcomeRef.current = null;
      pending?.settle({ aborted: true });
    };
  }, []);

  const runGeneration = useCallback(
    async (input: {
      sessionId: string;
      action: BattleStorySessionAction;
      sourceChapterId?: string;
      source: BattleStorySessionSource;
      seed: BattleStorySessionSeed;
      chapterPlan?: BattleStoryChapterPlan;
      workingCombatants: Array<Record<string, unknown>>;
      sessionSummary?: string;
      recentChapters: ReturnType<typeof buildChapterRequestWindow>;
      chapterIndexHint?: number;
      userGuidance: string;
    }): Promise<({ aborted: true } | (CompletedStoryGeneration & { aborted?: false }))> => {
      if (isCooldown) {
        throw new Error(`冷却中，请等待 ${remainingTime} 秒后再继续。`);
      }

      // Detach every retry input from editable arena/session state before dispatch.
      input = freezeBattleStoryCommit(structuredClone(input));
      const selectionEpoch = viewEpochRef.current;
      setActionError(null);
      setNotice(null);
      setIsGenerating(true);
      setGeneratingAction(input.action);
      setStreamingMarkdown('');
      setTruncatedChapterText('');
      setStreamSoftTimeoutWarning(null);
      setStreamChapterIndex(input.chapterIndexHint ?? null);
      const fallbackCharacterGuidances = extractChapterGuidancesFromWorkingCombatants(
        input.workingCombatants
      );
      const fallbackCardSnapshot: BattleStoryChapterCardSnapshot = {
        ...(input.userGuidance.trim() ? { userGuidance: input.userGuidance.trim() } : {}),
        ...(fallbackCharacterGuidances ? { characterGuidances: fallbackCharacterGuidances } : {}),
      };
      setStreamCardSnapshot(Object.keys(fallbackCardSnapshot).length > 0 ? fallbackCardSnapshot : null);
      const generationController = new AbortController();
      generationAbortControllerRef.current?.abort(STREAM_ABORT_REASON_USER);
      generationAbortControllerRef.current = generationController;
      let responseStatus: number | null = null;
      let requestAccepted = false;
      let cooldownHandled = false;
      let revealGeneratedResult: ReturnType<typeof beginResultNavigation> | null = null;
      let dispatchGuard: { isCurrent: () => boolean; blocked: boolean } | null = null;

      try {
        const originalAuth = readLocalStorageString('mahoshojo_auth');
        const originalActorEpoch = actorEpochRef.current;
        const preparedHeaders = await buildRequestHeaders(true);
        if (!mountedRef.current || generationController.signal.aborted) return { aborted: true };
        if (actorEpochRef.current !== originalActorEpoch || readLocalStorageString('mahoshojo_auth') !== originalAuth) {
          throw new Error('登录身份在准备请求时发生变化，本次未发起生成。请确认当前身份后重试。');
        }
        const originalHeaders = withArenaGenerationActorToken(preparedHeaders);
        const requestBody = JSON.stringify({
          sessionId: input.sessionId,
          generationRequestId: secureRandomUUID(),
          action: input.action,
          ...(input.sourceChapterId ? { sourceChapterId: input.sourceChapterId } : {}),
          ...(typeof input.chapterIndexHint === 'number' ? { chapterIndex: input.chapterIndexHint } : {}),
          ...(input.chapterPlan ? { chapterPlan: { totalChapters: input.chapterPlan.totalChapters } } : {}),
          chapterContext: {
            sessionSummary: input.sessionSummary,
            recentChapters: input.recentChapters,
            workingCombatants: input.workingCombatants,
          },
          seed: {
            combatants: input.seed.combatants,
            scenario: input.seed.scenario ?? null,
            auxScenarios: input.seed.auxScenarios ?? [],
            materials: input.seed.materials ?? [],
            questionnaires: input.seed.questionnaires ?? [],
            mode: input.source.mode,
            storyLength: input.source.storyLength,
            customStoryLength: input.source.customStoryLength,
            language: input.source.language,
            settings: input.seed.settings,
          },
          userGuidance: input.userGuidance,
          ...(customProviderPayload ? { customProvider: customProviderPayload } : {}),
        });
        // Complete fallible local construction before acquiring the single-use dispatch lease.
        revealGeneratedResult = beginResultNavigation(generationController, generationController.signal);
        const preparedActor = originalHeaders.get(ARENA_GENERATION_ACTOR_TOKEN_HEADER);
        dispatchGuard = {
          blocked: false,
          isCurrent: () => mountedRef.current && !generationController.signal.aborted
            && actorEpochRef.current === originalActorEpoch && readLocalStorageString('mahoshojo_auth') === originalAuth
            && withArenaGenerationActorToken({}, { createIfMissing: false }).get(ARENA_GENERATION_ACTOR_TOKEN_HEADER) === preparedActor,
        };
        const generationIntent = generationApiIntentLatch.tryAcquire();
        if (!generationIntent) throw new Error('已有生成请求正在处理中，请勿重复提交。');
        generationDispatchGuardRef.current = dispatchGuard;
        const response = await generationIntent.dispatch('/api/arena/session/generate-next', {
          method: 'POST', headers: originalHeaders, signal: generationController.signal, body: requestBody,
        });
        const actorBeforeResponse = withArenaGenerationActorToken({}, { createIfMissing: false }).get(ARENA_GENERATION_ACTOR_TOKEN_HEADER);
        if (mountedRef.current && actorEpochRef.current === originalActorEpoch && readLocalStorageString('mahoshojo_auth') === originalAuth
          && actorBeforeResponse === originalHeaders.get(ARENA_GENERATION_ACTOR_TOKEN_HEADER)) {
          captureArenaGenerationActorToken(response);
        }
        // Keep this response's actor locally even when a newer identity owns the global adapter.
        const roleHeaders = new Headers(originalHeaders);
        const returnedActor = response.headers.get(ARENA_GENERATION_ACTOR_TOKEN_HEADER)?.trim();
        if (returnedActor) roleHeaders.set(ARENA_GENERATION_ACTOR_TOKEN_HEADER, returnedActor);
        roleHeaders.delete('Accept');
        const originalActor = roleHeaders.get(ARENA_GENERATION_ACTOR_TOKEN_HEADER);
        const isActorCurrent = () => actorEpochRef.current === originalActorEpoch && readLocalStorageString('mahoshojo_auth') === originalAuth
          && withArenaGenerationActorToken({}, { createIfMissing: false }).get(ARENA_GENERATION_ACTOR_TOKEN_HEADER) === originalActor;
        responseStatus = response.status;

        if (response.status === 429) {
          const retryAfterMs = readRetryAfterMs(response, cooldownMs);
          startCooldown(retryAfterMs);
          cooldownHandled = true;
          const { payload } = await readJsonOrTextFromResponse(response);
          throw new Error(
            resolveApiErrorMessage({
              payload,
              fallback: `请求过于频繁，请等待 ${Math.ceil(retryAfterMs / 1000)} 秒后再试。`,
            })
          );
        }

        if (!response.ok) {
          startCooldown(
            resolveBattleStoryRequestCooldownMs({
              fullCooldownMs: cooldownMs,
              requestAccepted,
              status: responseStatus,
            })
          );
          cooldownHandled = true;
          const { payload } = await readJsonOrTextFromResponse(response);
          const serverMessage = resolveApiErrorMessage({
            payload,
            fallback: '连续战报生成失败',
          });
          throw new Error(
            isFatalStatus(response.status)
              ? formatHttpErrorMessage({
                  serverMessage,
                  status: response.status,
                  fallback: '连续战报生成失败',
                })
              : serverMessage
          );
        }

        requestAccepted = true;

        let sessionMeta: Record<string, unknown> | null = null;
        let digestPayload: Record<string, unknown> | null = null;
        let metaPayload: Record<string, unknown> | null = null;
        let donePayload: Record<string, unknown> | null = null;
        let sawDone = false;
        let responseGenerationId: string | null = null;
        let latestCardSnapshot: BattleStoryChapterCardSnapshot = { ...fallbackCardSnapshot };

        const patchStreamCardSnapshot = (patch: Partial<BattleStoryChapterCardSnapshot>) => {
          latestCardSnapshot = {
            ...latestCardSnapshot,
            ...patch,
          };
          setStreamCardSnapshot(
            Object.keys(latestCardSnapshot).length > 0
              ? { ...latestCardSnapshot }
              : null
          );
        };

        const headerMeta = parseBattleStoryStreamMetaHeader(
          response.headers.get('x-mahoshojo-stream-meta')
        );
        responseGenerationId = response.headers.get('x-mahoshojo-generation-id')?.trim()
          || headerMeta.generationId;
        if (Object.keys(headerMeta.snapshot).length > 0) {
          patchStreamCardSnapshot(headerMeta.snapshot);
        }

        // SSE 可能在同一批次传来末段正文和失败终态，不能从上次渲染读取正文。
        let receivedText = '';
        const result = await readTextAndReasoningStreamFromResponse(response, {
          label: '连续战报章节生成',
          timeoutMode: 'soft',
          onSoftTimeout: (event) => {
            setStreamSoftTimeoutWarning(buildStreamSoftTimeoutMessage(event));
          },
          onText: (text) => {
            receivedText = text;
            setStreamingMarkdown(text);
            if (text.trim()) revealGeneratedResult?.();
          },
          onReasoning: (reasoning) => {
            patchStreamCardSnapshot({ aiReasoning: reasoning });
          },
          onTelemetry: (payload) => {
            patchStreamCardSnapshot({
              aiModel: typeof payload.aiModel === 'string' ? payload.aiModel.trim() : null,
              aiUsage: normalizeUsage(payload.usage),
              narrativeHistoryReadCount:
                typeof payload.narrativeHistoryReadCount === 'number'
                  ? payload.narrativeHistoryReadCount
                  : null,
            });
          },
          onMeta: (payload) => {
            patchStreamCardSnapshot({
              streamUpdateMetaDebug: {
                source: 'sse',
                parseOk: payload.parseOk === true,
                ...(typeof payload.error === 'string' ? { error: payload.error } : {}),
                ...(typeof payload.raw === 'string' ? { raw: payload.raw } : {}),
                ...(typeof payload.rawTruncated === 'boolean'
                  ? { rawTruncated: payload.rawTruncated }
                  : {}),
                ...(payload.meta && typeof payload.meta === 'object'
                  ? { meta: payload.meta as NonNullable<
                      BattleStoryChapterCardSnapshot['streamUpdateMetaDebug']
                    >['meta'] }
                  : {}),
              },
            });
            if (payload.parseOk && payload.meta && typeof payload.meta === 'object') {
              metaPayload = payload.meta as Record<string, unknown>;
            }
          },
          onEvent: (event, payload) => {
            if (payload && typeof payload === 'object' && 'code' in payload && payload.code === 'AI_OUTPUT_TRUNCATED'
              && (event === 'error' || (event === 'done' && 'ok' in payload && payload.ok === false))
              && receivedText.trim() && mountedRef.current && !generationController.signal.aborted
              && selectionEpoch === viewEpochRef.current && isActorCurrent()) {
              setTruncatedChapterText(receivedText);
            }
            if (event === 'session_meta' && payload && typeof payload === 'object') {
              sessionMeta = payload as Record<string, unknown>;
              const generationId = readStringField(sessionMeta, 'generationId');
              if (generationId) {
                responseGenerationId = generationId;
              }
              const chapterIndex = readNumberField(sessionMeta, 'chapterIndex');
              if (chapterIndex) {
                setStreamChapterIndex(chapterIndex);
              }
              return;
            }
            if (event === 'chapter_digest' && payload && typeof payload === 'object') {
              digestPayload = payload as Record<string, unknown>;
              return;
            }
            if (event === 'done') {
              sawDone = true;
              donePayload = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null;
            }
          },
        });

        if (!sawDone) {
          throw new Error('连接结束但未收到 done 事件，请稍后重试。');
        }

        const doneOk = donePayload ? donePayload['ok'] : undefined;
        if (doneOk === false) {
          const doneError = String(donePayload ? donePayload['error'] ?? '' : '').trim();
          const message = doneError || '服务端在完成阶段返回了失败状态。';
          throw new Error(message);
        }

        const markdown = result.text.trim();
        if (!markdown) {
          throw new Error('未收到有效的章节正文。');
        }

        const chapterIndex =
          readNumberField(digestPayload, 'chapterIndex') ||
          readNumberField(sessionMeta, 'chapterIndex') ||
          input.chapterIndexHint ||
          Math.max(1, input.recentChapters.length + (input.action === 'rewrite' ? 0 : 1));
        const metaReport = metaPayload ? metaPayload['report'] : undefined;
        const metaImpacts = metaPayload ? metaPayload['impacts'] : undefined;

        const digest = buildBattleStoryDeterministicDigest({
          markdown,
          reportJson: metaReport ? { report: metaReport } : null,
          impacts: metaImpacts,
          chapterIndex,
        });

        if (digestPayload) {
          const chapterTitle = readStringField(digestPayload, 'chapterTitle');
          if (chapterTitle) {
            digest.chapterTitle = chapterTitle;
          }
          const winner = readStringField(digestPayload, 'winner');
          if (winner) {
            digest.winner = winner;
          }
          const officialConclusion = readStringField(digestPayload, 'officialConclusion');
          if (officialConclusion) {
            digest.officialConclusion = officialConclusion;
          }
          const bodyExcerpt = readStringField(digestPayload, 'bodyExcerpt');
          if (bodyExcerpt) {
            digest.bodyExcerpt = bodyExcerpt;
          }
          const impactDigest = Array.isArray(digestPayload['impactDigest'])
            ? (digestPayload['impactDigest'] as unknown[])
            : null;
          if (impactDigest && impactDigest.length > 0) {
            digest.impactDigest = impactDigest as BattleStoryDeterministicDigest['impactDigest'];
          }
        }

        const reportJson: Record<string, unknown> = {
          ...(metaReport && typeof metaReport === 'object'
            ? { report: metaReport }
            : {}),
          ...(Array.isArray(metaImpacts) ? { impacts: metaImpacts } : {}),
        };

        const completed: CompletedStoryGeneration = freezeBattleStoryCommit({
          markdown, reportJson, digest, chapterIndex, selectionEpoch,
          generationId: responseGenerationId ?? readStringField(sessionMeta, 'generationId'),
          cardSnapshot: Object.keys(latestCardSnapshot).length > 0 ? latestCardSnapshot : null,
          nextWorkingCombatants: input.workingCombatants,
        });
        if (!mountedRef.current || generationController.signal.aborted) return { aborted: true };
        // Retain the full body before any role payload preparation, network, or JSON parsing.
        let settle!: PendingRoleOutcome['settle'];
        const decision = new Promise<CompletedStoryGeneration | { aborted: true }>((resolve) => { settle = resolve; });
        let roleBody: string | undefined;
        const pending: PendingRoleOutcome = {
          output: completed, source: input.source, action: input.action,
          role: { status: 'unresolved' }, roleBusy: false, contextCurrent: true,
          isActorCurrent, settle,
          resolveRoles: async () => {
            roleBody ??= JSON.stringify(await buildArenaReconciliationRetryPayload(
              completed.generationId!, input.workingCombatants as ArenaReconciliationRetryCombatant[]));
            if (!isActorCurrent()) throw new Error('登录身份已变化，本章仅可阅读或导出。');
            return resolveWebBattleStoryRoles({ body: roleBody, headers: roleHeaders, workingCombatants: input.workingCombatants });
          },
        };
        pendingRoleOutcomeRef.current = pending;
        setPendingRoleOutcome(pending);
        setIsGenerating(false);
        setGeneratingAction(null);
        generationAbortControllerRef.current = null;
        startCooldown();
        cooldownHandled = true;
        if (!input.seed.settings.writeArenaHistory && !input.seed.settings.writeCurrentState) {
          pending.role = { status: 'not-requested' };
          settle(completed);
        } else if (!completed.generationId) {
          const warning = '⚠️ 本章缺少服务器 generationId，已保留原角色状态。';
          pending.role = { status: 'legacy-no-generation', warning };
          settle({ ...completed, warning });
        } else {
          void handleRetryStoryRoles();
        }
        const resolved = await decision;
        return mountedRef.current && pendingRoleOutcomeRef.current === pending ? resolved : { aborted: true };
      } catch (error) {
        // 同批次终态失败会在定位 effect 提交前移除实时卡片。
        // 只撤销定位通知，避免滚向旧章节；不改变生成请求的取消语义。
        revealGeneratedResult?.cancel();
        if (generationController.signal.aborted) {
          startCooldown();
          cooldownHandled = true;
          setNotice(
            generationController.signal.reason === STREAM_ABORT_REASON_USER
              ? '已手动停止连续战报生成。当前预览可能不完整，本次不会写入章节。'
              : '连续战报流已中断。当前预览可能不完整，本次不会写入章节。'
          );
          return { aborted: true };
        }
        if (dispatchGuard?.blocked) {
          throw new Error('登录身份在准备请求时发生变化，本次未发起生成。请确认当前身份后重试。');
        }
        const errorMessage = error instanceof Error ? error.message.trim() : '';
        const isLocalCooldownError = Boolean(errorMessage) && errorMessage.includes('冷却中');
        if (!isLocalCooldownError && !cooldownHandled) {
          startCooldown(
            resolveBattleStoryRequestCooldownMs({
              fullCooldownMs: cooldownMs,
              requestAccepted,
              status: responseStatus,
            })
          );
        }
        throw error;
      } finally {
        if (generationDispatchGuardRef.current === dispatchGuard) generationDispatchGuardRef.current = null;
        if (generationAbortControllerRef.current === generationController) {
          generationAbortControllerRef.current = null;
        }
        if (mountedRef.current) {
          setIsGenerating(false);
          setGeneratingAction(null);
          setStreamSoftTimeoutWarning(null);
        }
      }
    },
    [
      generationApiIntentLatch,
      beginResultNavigation,
      handleRetryStoryRoles,
      buildRequestHeaders,
      cooldownMs,
      customProviderPayload,
      isCooldown,
      remainingTime,
      startCooldown,
    ]
  );

  const persistCompletedChapter = useCallback(async (pending: PendingCompletedChapter, retry = false) => {
    setIsSavingChapter(true);
    setActionError(null);
    let committed = false;
    let attemptedCommit = false;
    try {
      const expectedReceipt = pending.kind === 'branch'
        ? createBattleStoryBranchReceipt(pending.commit)
        : pending.kind === 'middle-rewrite' ? createBattleStoryMiddleRewriteReceipt(pending.commit)
        : pending.kind === 'tail-rewrite' ? createBattleStoryTailRewriteReceipt(pending.commit)
          : createBattleStoryCommitReceipt(pending.commit);
      const previousReceipt = retry
        ? pending.kind === 'branch'
          ? await getBattleStoryBranchOperationReceipt(pending.commit.session.id, pending.commit.operationId, expectedReceipt.contentDigest)
          : pending.kind === 'middle-rewrite'
            ? await getBattleStoryMiddleRewriteOperationReceipt(pending.commit.session.id, pending.commit.operationId, expectedReceipt.contentDigest)
          : pending.kind === 'tail-rewrite'
            ? await getBattleStoryTailRewriteOperationReceipt(pending.commit.session.id, pending.commit.operationId, expectedReceipt.contentDigest)
            : await getBattleStoryOperationReceipt(pending.commit.operationId)
        : null;
      if (previousReceipt && digestBattleStoryCommitValue(previousReceipt) !== digestBattleStoryCommitValue(expectedReceipt)) {
        throw new BattleStoryCommitConflictError('保存操作与已有章节不一致，请先导出本章。');
      }
      if (!previousReceipt && retry && pending.saveEvidence !== 'not-written') {
        if (pending.kind === 'linear' && pending.commit.action === 'start') {
          pending.requiresNewSession = true;
          setPendingCompletedChapter({ ...pending });
          setActionError('无法确认这章是否曾保存。请导出正文，或另存为新会话。');
        } else {
          setActionError('无法确认本章是否曾保存。仅可核对原保存状态，请保留或导出本章；不会再次写入或重新生成。');
        }
        return;
      }
      if (!previousReceipt) {
        attemptedCommit = true;
        if (pending.kind === 'branch') await commitCompletedBattleStoryBranch(pending.commit);
        else if (pending.kind === 'tail-rewrite') await commitCompletedBattleStoryTailRewrite(pending.commit);
        else if (pending.kind === 'middle-rewrite') await commitCompletedBattleStoryMiddleRewrite(pending.commit);
        else await commitCompletedBattleStoryChapter(pending.commit);
      }
      committed = true;
      if (pending.kind === 'tail-rewrite' || pending.kind === 'middle-rewrite') delete summaryRetryAtRef.current[pending.commit.session.id];
      pendingCompletedChapterRef.current = null;
      setPendingCompletedChapter(null);
      setPendingStartSession(null);
      await refreshSessionList();
      if (pending.selectionEpoch === undefined || pending.selectionEpoch === viewEpochRef.current) {
        await loadSession(pending.commit.session.id);
        setUnreadSavedSessionId(pending.selectionEpoch === undefined || pending.selectionEpoch === viewEpochRef.current
          ? null : pending.commit.session.id);
      } else setUnreadSavedSessionId(pending.commit.session.id);
      if (pending.warning) setNotice(pending.warning);
      void refreshSummaryIfNeeded(pending.commit.session, pending.chapters);
    } catch (error) {
      if (committed) {
        setUnreadSavedSessionId(pending.commit.session.id);
        setActionError('本章已保存，但暂时无法读取。请点击重新读取，无需重新生成。');
        return;
      }
      // Only this writer's explicit preflight/abort error proves that no records committed.
      // A generic lost reply cannot authorize resurrecting any subsequently deleted chapter.
      if (!retry || attemptedCommit) {
        pending.saveEvidence = advanceBattleStorySaveEvidence(pending.saveEvidence,
          error instanceof BattleStoryCommitNotSavedError ? 'not-written' : 'unknown');
      }
      if (pendingCompletedChapterRef.current === pending) setPendingCompletedChapter({ ...pending });
      setActionError(normalizeErrorMessage(error, '本章保存失败，请重试保存或导出本章。'));
    } finally {
      setIsSavingChapter(false);
    }
  }, [loadSession, refreshSessionList, refreshSummaryIfNeeded]);

  const handleReloadSavedChapter = useCallback(async () => {
    if (!unreadSavedSessionId) return;
    const selectionEpoch = ++viewEpochRef.current;
    sessionReaderRef.current?.invalidate();
    const stillSelected = () => mountedRef.current && selectionEpoch === viewEpochRef.current;
    try {
      await refreshSessionList();
      if (!stillSelected()) return;
      await loadSession(unreadSavedSessionId);
      if (!stillSelected()) return;
      setUnreadSavedSessionId(null);
      setActionError(null);
    } catch { if (stillSelected()) setActionError('本章已保存，但暂时无法读取，请稍后再试。'); }
  }, [loadSession, refreshSessionList, unreadSavedSessionId]);

  const retainCompletedChapter = useCallback((pending: PendingCompletedChapter) => {
    // Own the complete result before the first storage attempt; retries never enter runGeneration.
    pendingCompletedChapterRef.current = pending;
    setPendingCompletedChapter(pending);
    // Rewrite receipt factories freeze and validate inside the save error boundary.
    if (pending.kind !== 'tail-rewrite' && pending.kind !== 'middle-rewrite') freezeBattleStoryCommit(pending.commit);
    clearPendingRoleOutcome();
  }, [clearPendingRoleOutcome]);

  const handleRetrySaveChapter = useCallback(async () => {
    const pending = pendingCompletedChapterRef.current;
    if (!pending || chapterOperationBusyRef.current) return;
    chapterOperationBusyRef.current = true;
    try { await persistCompletedChapter(pending, true); }
    finally { chapterOperationBusyRef.current = false; }
  }, [persistCompletedChapter]);

  const handleSavePendingAsNewSession = useCallback(async () => {
    const pending = pendingCompletedChapterRef.current;
    if (!pending || pending.kind !== 'linear' || pending.commit.action !== 'start' || !pending.requiresNewSession || chapterOperationBusyRef.current) return;
    if (!window.confirm('将保留的首章另存为新会话？不会重新生成内容。')) return;
    chapterOperationBusyRef.current = true;
    try {
      const sessionId = secureRandomUUID();
      const chapterId = secureRandomUUID();
      const commit: WebBattleStoryCompletedCommit = {
        ...pending.commit, operationId: chapterId,
        session: { ...pending.commit.session, id: sessionId, lastChapterId: chapterId },
        chapter: { ...pending.commit.chapter, id: chapterId, sessionId },
        checkpoints: pending.commit.checkpoints.map((checkpoint) => ({
          ...checkpoint, id: secureRandomUUID(), sessionId,
          ...(checkpoint.chapterId ? { chapterId } : {}),
        })),
      };
      const next: PendingCompletedChapter = {
        kind: 'linear', commit, chapters: [commit.chapter], warning: pending.warning, selectionEpoch: viewEpochRef.current,
      };
      retainCompletedChapter(next);
      await persistCompletedChapter(next);
    } catch (error) { setActionError(normalizeErrorMessage(error, '另存为新会话失败，原章节仍保留。')); } finally { chapterOperationBusyRef.current = false; }
  }, [persistCompletedChapter, retainCompletedChapter]);

  const handleExportPendingChapter = useCallback(() => {
    const pending = pendingCompletedChapterRef.current;
    if (!pending) return;
    downloadBlob(new Blob([pending.commit.chapter.markdown], { type: 'text/markdown;charset=utf-8' }),
      `${pending.commit.chapter.title || '未保存章节'}.md`);
  }, []);

  const handleDiscardPendingChapter = useCallback(() => {
    if (chapterOperationBusyRef.current || !pendingCompletedChapterRef.current) return;
    if (!window.confirm('丢弃尚未保存的章节？请先导出需要保留的正文。')) return;
    pendingCompletedChapterRef.current = null;
    setPendingCompletedChapter(null);
    setPendingStartSession(null);
    setActionError(null);
  }, []);

  useEffect(() => {
    if (!pendingCompletedChapter && !pendingRoleOutcome && !chapterDeletionPending) return;
    const beforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [pendingCompletedChapter, pendingRoleOutcome, chapterDeletionPending]);

  const handleStartSession = useCallback(async () => {
    if (chapterOperationBusyRef.current || legacyDeletionCountRef.current > 0 || pendingCompletedChapterRef.current || pendingRoleOutcomeRef.current) return;
    if (!startSessionCheck.canStart) {
      setActionError(startSessionCheck.reason);
      return;
    }

    chapterOperationBusyRef.current = true;
    try {
      // Reject an invalid draft before resolving (and replacing) random combatant placeholders.
      const preflight = findInvalidAdjudication(useBattleStore.getState().adjudicationEvents);
      if (preflight) {
        setActionError(preflight.message);
        focusAdjudicationEvent(preflight.eventId);
        return;
      }
      await handleResolveRandomPlaceholders();
      const state = useBattleStore.getState();
      const invalidEvent = findInvalidAdjudication(state.adjudicationEvents);
      if (invalidEvent) {
        setActionError(invalidEvent.message);
        focusAdjudicationEvent(invalidEvent.eventId);
        return;
      }
      const readableCombatants = toReadableCombatants(state.combatants);
      // Detach the initial, unamplified input before generation; freezing pending results must not freeze arena drafts.
      const snapshot = structuredClone(buildBattleStorySessionSeedSnapshot({
        combatants: readableCombatants,
        battleMode: state.battleMode,
        scenario: state.scenario,
        auxScenarios: state.auxScenarios,
        materials: state.materials,
        selectedQuestionnaires: state.selectedQuestionnaires,
        adjudicationEvents: state.adjudicationEvents,
        selectedLanguage: state.selectedLanguage,
        storyLength: state.storyLength,
        customStoryLength: state.customStoryLength,
        settings: state.settings,
        providerMode: customProviderPayload?.providerId === 'system' || !customProviderPayload ? 'system' : 'custom',
        providerId: customProviderPayload?.providerId ?? 'system',
        modelId: customProviderPayload?.modelId,
      }));

      const sessionDraft = createBattleStorySessionRecord({
        title: snapshot.titleHint,
        source: snapshot.source,
        seed: snapshot.seed,
        workingCombatants: snapshot.workingCombatants,
        lastChapterInputCombatants: snapshot.workingCombatants,
        chapterPlan: draftChapterPlan ?? undefined,
      });
      setPendingStartSession(sessionDraft);

      const generated = await runGeneration({
        sessionId: sessionDraft.id,
        action: 'start',
        source: snapshot.source,
        seed: snapshot.seed,
        chapterPlan: sessionDraft.chapterPlan,
        workingCombatants: snapshot.workingCombatants,
        recentChapters: [],
        sessionSummary: undefined,
        chapterIndexHint: 1,
        userGuidance: state.settings.userGuidance,
      });
      if (generated.aborted) {
        setPendingStartSession(null);
        return;
      }

      const commit = buildCompletedBattleStoryCommit({
        action: 'start', session: sessionDraft, expected: null,
        operationId: secureRandomUUID(), checkpointId: secureRandomUUID(), initialCheckpointId: secureRandomUUID(),
        now: Date.now(), source: snapshot.source, inputCombatants: snapshot.workingCombatants, generated,
      });
      const pending: PendingCompletedChapter = { kind: 'linear', commit, chapters: [commit.chapter], warning: generated.warning, selectionEpoch: generated.selectionEpoch };
      retainCompletedChapter(pending);
      await persistCompletedChapter(pending);
    } catch (error) {
      setActionError(normalizeErrorMessage(error, '创建连续战报会话失败。'));
      if (!pendingCompletedChapterRef.current && !pendingRoleOutcomeRef.current) setPendingStartSession(null);
    } finally {
      chapterOperationBusyRef.current = false;
    }
  }, [
    customProviderPayload, draftChapterPlan, handleResolveRandomPlaceholders,
    persistCompletedChapter, retainCompletedChapter, runGeneration, startSessionCheck,
  ]);

  const handleContinueSession = useCallback(async () => {
    if (chapterDeletionRef.current && !chapterDeletionRef.current.observed && chapterDeletionRef.current.commit.session.id === activeSessionRef.current?.id) {
      setActionError('请先只读核对截尾后的当前状态，再继续操作这个会话。'); return;
    }
    if (deleteSessionRef.current?.mode === 'unknown' && deleteSessionRef.current.session?.id === activeSessionRef.current?.id) {
      setDeleteSessionNotice('请先只读核对本机会话的删除状态，再继续操作这个会话。'); return;
    }
    if (chapterOperationBusyRef.current || legacyDeletionCountRef.current > 0 || pendingCompletedChapterRef.current || pendingRoleOutcomeRef.current) return;
    const sessionRecord = activeSessionRef.current ? structuredClone(activeSessionRef.current) : null;
    const activeChapters = getActiveBattleStoryChapters(structuredClone(chaptersRef.current));
    const latestChapter = getLatestBattleStoryChapter(activeChapters);
    if (!sessionRecord || activeChapters.length === 0) {
      setActionError('当前没有可续写的连续战报会话。');
      return;
    }
    if (willBattleStoryChapterExceedPlan({
      chapterPlan: sessionRecord.chapterPlan,
      nextChapterIndex: (latestChapter?.index ?? 0) + 1,
    })) {
      setActionError(`该会话已达到计划章节上限（共 ${sessionRecord.chapterPlan?.totalChapters} 章）`);
      return;
    }

    chapterOperationBusyRef.current = true;
    try {
      const expected = captureBattleStoryCommitExpected({
        session: sessionRecord, chapters: activeChapters,
        checkpoint: getBattleStoryCheckpointForBoundary(checkpointsRef.current, latestChapter!.index),
      });
      const nextSource = buildProviderSource(sessionRecord.source, customProviderPayload);
      const generated = await runGeneration({
        sessionId: sessionRecord.id,
        action: 'continue',
        sourceChapterId: sessionRecord.lastChapterId ?? undefined,
        source: nextSource,
        seed: sessionRecord.seed,
        chapterPlan: sessionRecord.chapterPlan,
        workingCombatants:
          Array.isArray(sessionRecord.workingCombatants) && sessionRecord.workingCombatants.length > 0
            ? (sessionRecord.workingCombatants as Array<Record<string, unknown>>)
            : (sessionRecord.seed.combatants as Array<Record<string, unknown>>),
        recentChapters: buildChapterRequestWindow(activeChapters),
        sessionSummary: sessionRecord.sessionSummary,
        chapterIndexHint: (latestChapter?.index ?? 0) + 1,
        userGuidance: useBattleStore.getState().settings.userGuidance,
      });
      if (generated.aborted) {
        return;
      }

      const previousWorkingCombatants =
        Array.isArray(sessionRecord.workingCombatants) && sessionRecord.workingCombatants.length > 0
          ? (sessionRecord.workingCombatants as Array<Record<string, unknown>>)
          : (sessionRecord.seed.combatants as Array<Record<string, unknown>>);

      const commit = buildCompletedBattleStoryCommit({
        action: 'continue', session: sessionRecord, expected,
        operationId: secureRandomUUID(), checkpointId: secureRandomUUID(), now: Date.now(),
        source: nextSource, inputCombatants: previousWorkingCombatants, generated,
      });
      const pending: PendingCompletedChapter = { kind: 'linear', commit, chapters: sortBattleStoryChapters([...activeChapters, commit.chapter]), warning: generated.warning, selectionEpoch: generated.selectionEpoch };
      retainCompletedChapter(pending);
      await persistCompletedChapter(pending);
    } catch (error) {
      setActionError(normalizeErrorMessage(error, '续写连续战报失败。'));
    } finally {
      chapterOperationBusyRef.current = false;
    }
  }, [customProviderPayload, persistCompletedChapter, retainCompletedChapter, runGeneration,
  ]);

  const handleBranchFromChapter = useCallback(async (targetChapterId?: string | null) => {
    if (chapterDeletionRef.current && !chapterDeletionRef.current.observed && chapterDeletionRef.current.commit.session.id === activeSessionRef.current?.id) {
      setActionError('请先只读核对截尾后的当前状态，再继续操作这个会话。'); return;
    }
    if (deleteSessionRef.current?.mode === 'unknown' && deleteSessionRef.current.session?.id === activeSessionRef.current?.id) {
      setDeleteSessionNotice('请先只读核对本机会话的删除状态，再继续操作这个会话。'); return;
    }
    if (chapterOperationBusyRef.current || legacyDeletionCountRef.current > 0 || pendingCompletedChapterRef.current || pendingRoleOutcomeRef.current) return;
    const sourceSessionId = activeSessionRef.current?.id;
    const selectionEpoch = viewEpochRef.current;
    if (!sourceSessionId) { setActionError('当前没有可分支的章节。'); return; }
    chapterOperationBusyRef.current = true;
    try {
      // One readonly transaction owns the complete source, including superseded rows.
      // Never generate from the mutable, independently loaded page selection.
      const snapshot = freezeBattleStoryCommit(await readBattleStoryBranchSource(sourceSessionId));
      if (!mountedRef.current || selectionEpoch !== viewEpochRef.current) return;
      const sessionRecord = snapshot.session;
      const activeChapters = getActiveBattleStoryChapters(snapshot.chapters);
      const checkpointRecords = sortBattleStoryCheckpoints(snapshot.checkpoints);
      const latestChapter = getLatestBattleStoryChapter(activeChapters);
      const targetChapter = targetChapterId
        ? activeChapters.find((chapter) => chapter.id === targetChapterId) ?? null : latestChapter;
      if (!sessionRecord || !targetChapter || !latestChapter) {
        setActionError('当前没有可分支的章节。'); return;
      }
      const expected = captureBattleStoryBranchExpected(snapshot, targetChapter.id);
      if (willBattleStoryChapterExceedPlan({ chapterPlan: sessionRecord.chapterPlan, nextChapterIndex: targetChapter.index + 1 })) {
        setActionError(`该章节之后已达到计划章节上限（共 ${sessionRecord.chapterPlan?.totalChapters} 章）`); return;
      }
      const branchInputCombatants = resolveChapterOutputCombatants({
        session: sessionRecord, checkpoints: checkpointRecords, chapter: targetChapter, latestChapter,
      });
      if (!branchInputCombatants) {
        setActionError('该章节缺少“章末状态”快照，暂不支持从这里创建分支。'); return;
      }
      const nextSource = buildProviderSource(sessionRecord.source, customProviderPayload);
      const prefixChapters = activeChapters.filter((chapter) => chapter.index <= targetChapter.index);
      const summaryState = resolveAnchoredSummaryState({
        sessionSummary: sessionRecord.sessionSummary,
        summaryMeta: sessionRecord.summaryMeta,
        maxCoveredChapterIndex: targetChapter.index,
      });
      const branchDraft = createBattleStorySessionRecord({
        title: `${sessionRecord.title || targetChapter.title}（分支）`,
        branchLabel: buildBattleStoryBranchLabel({
          chapterIndex: targetChapter.index,
          chapterTitle: targetChapter.title,
        }),
        source: nextSource,
        seed: sessionRecord.seed,
        workingCombatants: branchInputCombatants,
        lastChapterInputCombatants: branchInputCombatants,
        sessionSummary: summaryState.sessionSummary,
        summaryMeta: summaryState.summaryMeta,
        chapterPlan: sessionRecord.chapterPlan,
        branchOf: {
          sessionId: sessionRecord.id,
          chapterId: targetChapter.id,
          chapterIndex: targetChapter.index,
          ...(targetChapter.title ? { chapterTitle: targetChapter.title } : {}),
          createdAt: Date.now(),
        },
      });

      const generated = await runGeneration({
        sessionId: branchDraft.id,
        action: 'branch',
        sourceChapterId: targetChapter.id,
        source: nextSource,
        seed: sessionRecord.seed,
        chapterPlan: branchDraft.chapterPlan,
        workingCombatants: branchInputCombatants,
        recentChapters: buildAnchoredChapterRequestWindow(prefixChapters, targetChapter.index),
        sessionSummary: summaryState.sessionSummary,
        chapterIndexHint: targetChapter.index + 1,
        userGuidance: useBattleStore.getState().settings.userGuidance,
      });
      if (generated.aborted) {
        return;
      }

      const { chapters: clonedChapters, chapterIdMap } = cloneBattleStoryActiveChaptersForNewSession({
        chapters: prefixChapters,
        newSessionId: branchDraft.id,
      });
      // A copied history row is not a receipt for another generation operation.
      for (const chapter of clonedChapters) delete (chapter as BattleStoryChapterRecord & { commitReceipt?: unknown }).commitReceipt;
      const clonedTargetChapterId = chapterIdMap.get(targetChapter.id)!;
      const clonedCheckpoints = cloneBattleStoryCheckpointsForNewSession({
        checkpoints: checkpointRecords,
        newSessionId: branchDraft.id,
        chapterIdMap,
        maxBoundaryIndex: targetChapter.index,
      });
      if (!getBattleStoryCheckpointForBoundary(clonedCheckpoints, 0)) {
        clonedCheckpoints.unshift(
          createBattleStoryCheckpointRecord({
            sessionId: branchDraft.id,
            boundaryIndex: 0,
            combatants: sessionRecord.seed.combatants,
          })
        );
      }
      if (!getBattleStoryCheckpointForBoundary(clonedCheckpoints, targetChapter.index)) {
        clonedCheckpoints.push(
          createBattleStoryCheckpointRecord({
            sessionId: branchDraft.id,
            boundaryIndex: targetChapter.index,
            chapterId: clonedTargetChapterId ?? undefined,
            combatants: branchInputCombatants,
          })
        );
      }

      const records = buildCompletedBattleStoryBranchRecords({
        session: branchDraft, prefixEndIndex: targetChapter.index, targetAnchorChapterId: clonedTargetChapterId,
        operationId: randomUUID(), checkpointId: randomUUID(), now: Date.now(),
        source: nextSource, inputCombatants: branchInputCombatants, generated,
        mapChapterId: (id) => chapterIdMap.get(id),
      });
      const commit: WebBattleStoryBranchCommit = {
        version: 2, action: 'branch', operationId: records.chapter.id, expected,
        session: records.session, chapter: records.chapter, copiedChapters: clonedChapters,
        checkpoints: sortBattleStoryCheckpoints([...clonedCheckpoints, ...records.checkpoints]),
      };
      const pending: PendingCompletedChapter = {
        kind: 'branch', commit, chapters: [...clonedChapters, records.chapter],
        warning: generated.warning, selectionEpoch: generated.selectionEpoch,
      };
      retainCompletedChapter(pending);
      await persistCompletedChapter(pending);
    } catch (error) {
      setActionError(normalizeErrorMessage(error, '创建分支会话失败。'));
    } finally {
      chapterOperationBusyRef.current = false;
    }
  }, [customProviderPayload, persistCompletedChapter, retainCompletedChapter, runGeneration]);

  const handleBranchSession = useCallback(async () => {
    const latestChapter = getLatestBattleStoryChapter(getActiveBattleStoryChapters(chaptersRef.current));
    await handleBranchFromChapter(latestChapter?.id ?? null);
  }, [handleBranchFromChapter]);

  const handleBranchSelectedChapter = useCallback(async () => {
    await handleBranchFromChapter(selectedChapterId);
  }, [handleBranchFromChapter, selectedChapterId]);

  const handleRewriteTailChapter = useCallback(async (sessionId: string, targetChapterId: string, selectionEpoch: number) => {
    chapterOperationBusyRef.current = true;
    try {
      // The click chooses an identity, not whichever tail happens to exist when the read finishes.
      const snapshot = freezeBattleStoryCommit(await readBattleStoryTailRewriteSource(sessionId));
      if (!mountedRef.current || selectionEpoch !== viewEpochRef.current) return;
      const expected = captureBattleStoryTailRewriteExpected(snapshot, targetChapterId);
      const sessionRecord = snapshot.session!;
      const activeChapters = getActiveBattleStoryChapters(snapshot.chapters);
      const targetChapter = activeChapters.find((chapter) => chapter.id === targetChapterId)!;
      const rewriteInputCombatants = resolveChapterInputCombatants({
        session: sessionRecord, checkpoints: snapshot.checkpoints, chapter: targetChapter, latestChapter: targetChapter,
      });
      if (!rewriteInputCombatants) {
        setActionError('该章节缺少“章前输入状态”快照，暂时无法安全重写。'); return;
      }
      const nextSource = buildProviderSource(sessionRecord.source, customProviderPayload);
      const summaryState = resolveAnchoredSummaryState({
        sessionSummary: sessionRecord.sessionSummary, summaryMeta: sessionRecord.summaryMeta,
        maxCoveredChapterIndex: targetChapter.index, invalidateWhenCoveredAtOrBeyond: true,
      });
      const generated = await runGeneration({
        sessionId, action: 'rewrite', sourceChapterId: targetChapterId,
        source: nextSource, seed: sessionRecord.seed, chapterPlan: sessionRecord.chapterPlan,
        workingCombatants: rewriteInputCombatants,
        recentChapters: buildAnchoredChapterRequestWindow(activeChapters, targetChapter.index),
        sessionSummary: summaryState.sessionSummary, chapterIndexHint: targetChapter.index,
        userGuidance: useBattleStore.getState().settings.userGuidance,
      });
      if (generated.aborted) return;
      const records = buildCompletedBattleStoryTailRewriteRecords({
        session: sessionRecord, targetChapter, operationId: secureRandomUUID(), checkpointId: secureRandomUUID(),
        now: Date.now(), source: nextSource, inputCombatants: rewriteInputCombatants, generated,
      });
      const commit: WebBattleStoryTailRewriteCommit = {
        version: 1, action: 'tail-rewrite', operationId: records.chapter.id, expected, ...records,
      };
      const pending: PendingCompletedChapter = {
        kind: 'tail-rewrite', commit,
        chapters: [...activeChapters.filter((chapter) => chapter.id !== targetChapterId), records.chapter],
        warning: generated.warning, selectionEpoch: generated.selectionEpoch,
      };
      retainCompletedChapter(pending);
      await persistCompletedChapter(pending);
    } catch (error) {
      setActionError(normalizeErrorMessage(error, '重写尾章失败。'));
    } finally {
      chapterOperationBusyRef.current = false;
    }
  }, [customProviderPayload, persistCompletedChapter, retainCompletedChapter, runGeneration]);

  const handleRewriteChapter = useCallback(async (targetChapterId?: string | null) => {
    if (chapterDeletionRef.current && !chapterDeletionRef.current.observed && chapterDeletionRef.current.commit.session.id === activeSessionRef.current?.id) {
      setActionError('请先只读核对截尾后的当前状态，再继续操作这个会话。'); return;
    }
    if (deleteSessionRef.current?.mode === 'unknown' && deleteSessionRef.current.session?.id === activeSessionRef.current?.id) {
      setDeleteSessionNotice('请先只读核对本机会话的删除状态，再继续操作这个会话。'); return;
    }
    if (chapterOperationBusyRef.current || legacyDeletionCountRef.current > 0 || pendingCompletedChapterRef.current || pendingRoleOutcomeRef.current) return;
    const selectedSession = activeSessionRef.current;
    const selectedChapters = getActiveBattleStoryChapters(chaptersRef.current);
    const selectedLatestChapter = getLatestBattleStoryChapter(selectedChapters);
    const selectedTargetChapter = targetChapterId
      ? selectedChapters.find((chapter) => chapter.id === targetChapterId) ?? null
      : selectedLatestChapter;

    if (!selectedSession || !selectedTargetChapter || !selectedLatestChapter) {
      setActionError('当前没有可重写的章节。');
      return;
    }

    if (selectedTargetChapter.id === selectedLatestChapter.id) {
      await handleRewriteTailChapter(selectedSession.id, selectedTargetChapter.id, viewEpochRef.current);
      return;
    }

    const selectionEpoch = viewEpochRef.current;
    const sessionId = selectedSession.id;
    const selectedTargetId = selectedTargetChapter.id;
    chapterOperationBusyRef.current = true;
    try {
      const snapshot = freezeBattleStoryCommit(await readBattleStorySource(sessionId));
      if (!mountedRef.current || selectionEpoch !== viewEpochRef.current) return;
      const expected = captureBattleStoryMiddleRewriteExpected(snapshot, selectedTargetId);
      const sessionRecord = snapshot.session!;
      const activeChapters = getActiveBattleStoryChapters(snapshot.chapters);
      const targetChapter = activeChapters.find((chapter) => chapter.id === expected.targetChapterId)!;
      const rewriteInputCombatants = resolveChapterInputCombatants({
        session: sessionRecord, checkpoints: snapshot.checkpoints, chapter: targetChapter,
        latestChapter: getLatestBattleStoryChapter(activeChapters),
      });
      if (!rewriteInputCombatants) {
        setActionError('该章节缺少“章前输入状态”快照，暂时无法安全重写。'); return;
      }
      const nextSource = buildProviderSource(sessionRecord.source, customProviderPayload);
      const summaryState = resolveAnchoredSummaryState({
        sessionSummary: sessionRecord.sessionSummary, summaryMeta: sessionRecord.summaryMeta,
        maxCoveredChapterIndex: targetChapter.index, invalidateWhenCoveredAtOrBeyond: true,
      });
      const generated = await runGeneration({
        sessionId: sessionRecord.id, action: 'rewrite', sourceChapterId: targetChapter.id,
        source: nextSource, seed: sessionRecord.seed, chapterPlan: sessionRecord.chapterPlan,
        workingCombatants: rewriteInputCombatants,
        recentChapters: buildAnchoredChapterRequestWindow(activeChapters, targetChapter.index),
        sessionSummary: summaryState.sessionSummary, chapterIndexHint: targetChapter.index,
        userGuidance: useBattleStore.getState().settings.userGuidance,
      });
      if (generated.aborted) return;
      const records = buildCompletedBattleStoryMiddleRewriteRecords({
        session: sessionRecord, targetChapter, operationId: secureRandomUUID(), checkpointId: secureRandomUUID(),
        now: Date.now(), source: nextSource, inputCombatants: rewriteInputCombatants, generated,
      });
      const commit: WebBattleStoryMiddleRewriteCommit = {
        version: 1, action: 'middle-rewrite', operationId: records.chapter.id, expected, ...records,
      };
      const pending: PendingCompletedChapter = {
        kind: 'middle-rewrite', commit,
        chapters: [...activeChapters.filter((chapter) => chapter.index < targetChapter.index), records.chapter],
        warning: generated.warning, selectionEpoch: generated.selectionEpoch,
      };
      retainCompletedChapter(pending);
      await persistCompletedChapter(pending);
    } catch (error) {
      setActionError(normalizeErrorMessage(error, '重写章节失败。'));
    } finally {
      chapterOperationBusyRef.current = false;
    }
  }, [customProviderPayload, handleRewriteTailChapter, persistCompletedChapter, retainCompletedChapter, runGeneration]);

  const handleRewriteLastChapter = useCallback(async () => {
    const latestChapter = getLatestBattleStoryChapter(getActiveBattleStoryChapters(chaptersRef.current));
    await handleRewriteChapter(latestChapter?.id ?? null);
  }, [handleRewriteChapter]);

  const handleRewriteSelectedChapter = useCallback(async () => {
    await handleRewriteChapter(selectedChapterId);
  }, [handleRewriteChapter, selectedChapterId]);

  const clearDeleteSession = useCallback(() => {
    const deletion = deleteSessionRef.current;
    if (!deletion || deletion.busy) return;
    deleteSessionRef.current = null;
    setDeleteSessionTarget(null); setDeleteSessionMessage(null); setDeleteSessionPreparing(false); setDeleteSessionDialogOpen(false);
    if (deletion.reserved) legacyDeletionCountRef.current -= 1;
    setIsDeletingSession(legacyDeletionCountRef.current > 0);
  }, []);

  const handleCancelDeleteSession = useCallback(() => {
    const deletion = deleteSessionRef.current;
    if (!deletion || deletion.busy) return;
    if (deletion.mode === 'unknown') { setDeleteSessionDialogOpen(false); return; }
    clearDeleteSession();
  }, [clearDeleteSession]);

  const handleDeleteSession = useCallback(async (sessionId?: string) => {
    if (chapterDeletionRef.current && !chapterDeletionRef.current.observed && chapterDeletionRef.current.commit.session.id === (sessionId?.trim() || activeSessionRef.current?.id)) {
      setActionError('请先只读核对截尾后的当前状态，再删除这个会话。'); return;
    }
    if (deleteSessionRef.current) { setDeleteSessionNotice('请先只读核对上一个删除状态，再删除其它会话。'); return; }
    if (chapterOperationBusyRef.current || legacyDeletionCountRef.current > 0
      || pendingCompletedChapterRef.current || pendingRoleOutcomeRef.current) return;
    // Capture the click before any I/O. A later selected B must not replace target A.
    const targetId = sessionId?.trim() || activeSessionRef.current?.id;
    if (!targetId) { setActionError('当前没有可删除的连续战报会话。'); return; }
    const deletion = { session: null as BattleStorySessionRecord | null, busy: false, reserved: true, mode: 'confirm' as const,
      reloadSelection: sessionReaderRef.current?.captureSelection({ clearOnError: true }) };
    deleteSessionRef.current = deletion;
    legacyDeletionCountRef.current += 1;
    setIsDeletingSession(true); setDeleteSessionPreparing(true); setActionError(null); setDeleteSessionNotice(null);
    try {
      const fresh = await getBattleStorySession(targetId);
      if (deleteSessionRef.current !== deletion || !mountedRef.current) return;
      if (!fresh) {
        if (activeSessionRef.current?.id === targetId) await deletion.reloadSelection?.(null);
        clearDeleteSession(); setDeleteSessionNotice('目前已确认本机会话不存在。');
        try { await refreshSessionList(); } catch (error) { setActionError(normalizeErrorMessage(error, '目录刷新失败，请只刷新故事目录。')); }
        return;
      }
      if (fresh.id !== targetId) throw new Error('读取的会话身份不匹配');
      deletion.session = freezeBattleStoryCommit(fresh);
      setDeleteSessionTarget(deletion.session); setDeleteSessionDialogOpen(true); setDeleteSessionMode('confirm'); setDeleteSessionMessage(null);
    } catch (error) {
      clearDeleteSession(); setActionError(normalizeErrorMessage(error, '无法核对删除目标，请重新读取。'));
    } finally { if (mountedRef.current) setDeleteSessionPreparing(false); }
  }, [clearDeleteSession, refreshSessionList]);

  const finishSessionDeletion = useCallback(async (deletion: NonNullable<typeof deleteSessionRef.current>, absent: boolean) => {
    if (!mountedRef.current || deleteSessionRef.current !== deletion) return;
    const target = deletion.session!;
    const message = absent ? '目前已确认本机会话不存在。' : `已删除连续战报会话《${formatBattleStoryDisplayTitle(target.title)}》。`;
    delete summaryRetryAtRef.current[target.id];
    try {
      const nextSessions = await refreshSessionList();
      if (nextSessions && activeSessionRef.current?.id === target.id) await deletion.reloadSelection?.(nextSessions[0]?.id ?? null);
      setDeleteSessionNotice(message);
    } catch (error) {
      // The deletion is known successful even if listing failed. Clear only the
      // original still-current selection so cached deleted prose cannot generate.
      if (activeSessionRef.current?.id === target.id) {
        try { await deletion.reloadSelection?.(null); } catch { /* pointer write failure cannot undo the confirmed deletion */ }
      }
      setDeleteSessionNotice(`${message}目录刷新失败，请只刷新故事目录。`);
      setActionError(normalizeErrorMessage(error, '目录刷新失败'));
    }
  }, [refreshSessionList]);

  const handleConfirmDeleteSession = useCallback(async () => {
    const deletion = deleteSessionRef.current;
    if (!deletion?.session || deletion.busy || deletion.mode !== 'confirm'
      || chapterOperationBusyRef.current || pendingCompletedChapterRef.current || pendingRoleOutcomeRef.current) return;
    deletion.busy = true; setDeleteSessionBusy(true);
    try {
      const outcome = await deleteBattleStorySession(deletion.session.id, deletion.session);
      if (!mountedRef.current || deleteSessionRef.current !== deletion) return;
      if (outcome.status === 'conflict') { setActionError('会话已变化，未删除。请重新读取并确认当前会话。'); }
      else await finishSessionDeletion(deletion, outcome.status === 'currently-absent');
      deletion.busy = false; clearDeleteSession();
    } catch (error) {
      if (error instanceof BattleStoryDeleteNotWrittenError) {
        deletion.busy = false; clearDeleteSession();
        setActionError(normalizeErrorMessage(error, '删除未写入，请重新读取并确认。'));
      } else {
        deletion.mode = 'unknown'; setDeleteSessionMode('unknown');
        if (deletion.reserved) { deletion.reserved = false; legacyDeletionCountRef.current -= 1; setIsDeletingSession(legacyDeletionCountRef.current > 0); }
        setDeleteSessionMessage('删除结果尚未确认。可只读核对当前状态，不会自动再次删除。');
      }
    } finally { deletion.busy = false; if (mountedRef.current) setDeleteSessionBusy(false); }
  }, [finishSessionDeletion, clearDeleteSession]);

  const handleObserveDeleteSession = useCallback(async () => {
    const deletion = deleteSessionRef.current;
    if (!deletion?.session || deletion.busy || deletion.mode !== 'unknown') return;
    deletion.busy = true; setDeleteSessionBusy(true);
    try {
      const current = await getBattleStorySession(deletion.session.id);
      if (!mountedRef.current || deleteSessionRef.current !== deletion) return;
      if (!current) await finishSessionDeletion(deletion, true);
      else setDeleteSessionNotice(digestBattleStoryCommitValue(current) === digestBattleStoryCommitValue(deletion.session)
        ? '原会话仍在，未确认删除。若仍要删除，请重新打开确认。'
        : '会话已经变化，未继续删除。请重新读取并确认。');
      deletion.busy = false; clearDeleteSession();
    } catch (error) {
      setDeleteSessionMessage(normalizeErrorMessage(error, '当前状态仍待确认，请稍后只读核对。'));
    } finally { deletion.busy = false; if (mountedRef.current) setDeleteSessionBusy(false); }
  }, [finishSessionDeletion, clearDeleteSession]);

  const handleExportDeleteSession = useCallback(async () => {
    const deletion = deleteSessionRef.current;
    if (!deletion?.session || deletion.busy || deletion.mode !== 'confirm') return;
    deletion.busy = true; setDeleteSessionBusy(true);
    try {
      const target = deletion.session;
      const chapterRecords = await listBattleStoryChaptersBySession(target.id, { limit: Number.MAX_SAFE_INTEGER, includeSuperseded: false, direction: 'next' });
      const current = await getBattleStorySession(target.id);
      if (!current || digestBattleStoryCommitValue(current) !== digestBattleStoryCommitValue(target)) throw new Error('会话已变化，未导出旧确认目标。请重新读取。');
      if (!mountedRef.current || deleteSessionRef.current !== deletion) return;
      const content = buildBattleStoryExportMarkdown(target, chapterRecords);
      downloadBlob(new Blob([content], { type: 'text/markdown;charset=utf-8' }), `${target.title || 'battle-story-session'}.md`);
      deletion.busy = false; clearDeleteSession();
      setDeleteSessionNotice('已导出原确认目标，请再次明确选择是否删除。');
    } catch (error) { setDeleteSessionMessage(normalizeErrorMessage(error, '导出失败，未删除会话。')); }
    finally { deletion.busy = false; if (mountedRef.current) setDeleteSessionBusy(false); }
  }, [clearDeleteSession]);

  const handleObserveChapterDeletion = useCallback(async () => {
    const deletion = chapterDeletionRef.current;
    if (!deletion || deletion.busy) return;
    deletion.busy = true; setChapterDeletionBusy(true);
    const reloadSelection = sessionReaderRef.current?.captureSelection({ clearOnError: true });
    const selectedSessionId = activeSessionRef.current?.id;
    const selectionEpoch = viewEpochRef.current;
    const stillSelected = () => mountedRef.current && chapterDeletionRef.current === deletion && selectionEpoch === viewEpochRef.current;
    try {
      const current = await readBattleStorySource(deletion.commit.session.id);
      if (!stillSelected()) return;
      const originalResult = deletion.outcome === 'unknown' ? '原截尾操作的历史结果仍无法确认。' : '原截尾操作已完成。';
      const currentState = !current.session ? '当前会话记录不存在。'
        : digestBattleStoryCommitValue(current) === digestBattleStoryCommitValue(deletion.source)
          ? '当前记录与确认时一致；这不能证明原操作未写入。'
          : current.chapters.some((chapter) => chapter.id === deletion.commit.expected.targetChapterId && chapter.status !== 'superseded')
            ? '当前原目标章仍在，故事记录已变化。' : '当前原目标章已不在活动章节中。';
      await refreshSessionList();
      if (!stillSelected()) return;
      if (selectedSessionId === deletion.commit.session.id) {
        const published = await reloadSelection?.(current.session ? deletion.commit.session.id : null);
        if (!published) return;
      }
      if (!stillSelected()) return;
      deletion.observed = true; setChapterDeletionPending(false);
      setChapterDeletionNotice(`${originalResult}${currentState}已重新读取，未再次删除；后续删除需要重新确认当前记录。`);
      setActionError(null);
    } catch (error) {
      setChapterDeletionNotice(normalizeErrorMessage(error, '当前截尾状态仍待核对，请稍后只读重试。'));
    } finally { deletion.busy = false; if (mountedRef.current) setChapterDeletionBusy(false); }
  }, [refreshSessionList]);

  const handleDeleteSelectedChapter = useCallback(async () => {
    if (chapterDeletionRef.current && !chapterDeletionRef.current.observed) {
      setActionError('请先只读核对上一次截尾的当前状态，再删除其它章节。'); return;
    }
    if (deleteSessionRef.current?.mode === 'unknown' && deleteSessionRef.current.session?.id === activeSessionRef.current?.id) {
      setDeleteSessionNotice('请先只读核对本机会话的删除状态，再继续操作这个会话。'); return;
    }
    if (legacyDeletionCountRef.current > 0 || chapterOperationBusyRef.current || pendingCompletedChapterRef.current || pendingRoleOutcomeRef.current) return;
    const selectedSession = activeSessionRef.current;
    const selectedChapters = getActiveBattleStoryChapters(chaptersRef.current);
    const selectedTarget = selectedChapterId
      ? selectedChapters.find((chapter) => chapter.id === selectedChapterId) ?? null
      : getLatestBattleStoryChapter(selectedChapters);
    if (!selectedSession || !selectedTarget) { setActionError('当前没有可删除的章节。'); return; }
    if (selectedTarget.index === 1) { await handleDeleteSession(selectedSession.id); return; }
    const sessionId = selectedSession.id; const targetId = selectedTarget.id;
    const selectionEpoch = viewEpochRef.current;
    const reloadSelection = sessionReaderRef.current?.captureSelection({ clearOnError: true });
    // Reserve before the first read: same-tick duplicate clicks must not open two confirmations.
    legacyDeletionCountRef.current += 1; setIsDeletingSession(true); setActionError(null);
    let deletion: NonNullable<typeof chapterDeletionRef.current> | null = null;
    let committed = false;
    try {
      const snapshot = freezeBattleStoryCommit(await readBattleStorySource(sessionId));
      if (!mountedRef.current || selectionEpoch !== viewEpochRef.current) return;
      const commit = buildBattleStoryTruncationCommit(snapshot, targetId, Date.now());
      const targetIndex = commit.expected.targetIndex;
      const remainingCount = snapshot.session!.chapterCount - targetIndex + 1;
      if (typeof window !== 'undefined' && !window.confirm(
        `确定删除第 ${targetIndex} 章及其后续 ${remainingCount - 1} 章吗？当前会话会回退到第 ${targetIndex - 1} 章结束状态。本地章节会被删除，但服务端历史战报记录不会删除。`
      )) return;
      if (!mountedRef.current || selectionEpoch !== viewEpochRef.current) return;
      deletion = { commit, source: snapshot, outcome: 'unknown', observed: false, busy: false };
      await commitBattleStoryTruncation(commit);
      committed = true; deletion.outcome = 'committed';
      delete summaryRetryAtRef.current[sessionId];
      await refreshSessionList();
      const published = await reloadSelection?.(sessionId);
      if (!published || selectionEpoch !== viewEpochRef.current) {
        // The guarded reader intentionally ignored a late publication. Keep the stale
        // source-session view fenced until a fresh, explicitly requested read completes.
        chapterDeletionRef.current = deletion; setChapterDeletionPending(true);
        setChapterDeletionNotice('截尾已完成，当前章节选择已变化。请只读核对当前状态，不会抢回原选中章节。');
        return;
      }
      setNotice(remainingCount === 1
        ? `已删除第 ${targetIndex} 章，当前会话回退到第 ${targetIndex - 1} 章。`
        : `已删除第 ${targetIndex} 章及其后续章节，当前会话回退到第 ${targetIndex - 1} 章。`);
      void refreshSummaryIfNeeded(commit.session, getActiveBattleStoryChapters(snapshot.chapters).filter((chapter) => chapter.index < targetIndex));
    } catch (error) {
      if (deletion && (committed || !(error instanceof BattleStoryCommitNotSavedError))) {
        chapterDeletionRef.current = deletion; setChapterDeletionPending(true);
        setChapterDeletionNotice(committed
          ? '截尾已完成，但当前章节读取失败。请只读核对当前状态，不要重复删除。'
          : '截尾结果尚未确认。请只读核对当前状态，不会自动再次删除。');
      } else setActionError(normalizeErrorMessage(error, '删除章节未写入，请重新读取并确认。'));
    } finally {
      legacyDeletionCountRef.current -= 1;
      setIsDeletingSession(legacyDeletionCountRef.current > 0);
    }
  }, [handleDeleteSession, refreshSessionList, refreshSummaryIfNeeded, selectedChapterId]);

  const handleSelectSession = useCallback(
    async (sessionId: string) => {
      viewEpochRef.current += 1;
      setTruncatedChapterText('');
      setPendingStartSession(null);
      setActionError(null);
      setNotice(null);
      await loadSession(sessionId, (error) => {
        setActionError(normalizeErrorMessage(error, '加载连续战报会话失败。'));
      });
    },
    [loadSession]
  );

  const handleExportMarkdown = useCallback(() => {
    const sessionRecord = activeSessionRef.current;
    const chapterRecords = chaptersRef.current;
    if (!sessionRecord || chapterRecords.length === 0) {
      setActionError('当前没有可导出的连续战报。');
      return;
    }

    const content = buildBattleStoryExportMarkdown(sessionRecord, chapterRecords);
    const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
    downloadBlob(blob, `${sessionRecord.title || 'battle-story-session'}.md`);
  }, []);

  const stopGeneration = useCallback(() => {
    generationAbortControllerRef.current?.abort(STREAM_ABORT_REASON_USER);
  }, []);

  return {
    isReady,
    pendingRoleOutcome: pendingRoleOutcome ? {
      output: pendingRoleOutcome.output, role: pendingRoleOutcome.role, source: pendingRoleOutcome.source,
      action: pendingRoleOutcome.action, roleBusy: pendingRoleOutcome.roleBusy, legacySaveState: pendingRoleOutcome.legacySaveState,
      canResolveRoles: canResolveBattleStoryRoles({ ...pendingRoleOutcome, commitFrozen: Boolean(pendingCompletedChapter) }),
      canDiscard: (!pendingRoleOutcome.roleBusy || !pendingRoleOutcome.contextCurrent) && (pendingRoleOutcome.role.status === 'unresolved' || !chapterOperationBusyRef.current),
    } : null,
    handleRetryStoryRoles,
    handleKeepOriginalStoryRoles,
    handleExportCompletedOutput,
    handleDiscardCompletedOutput,
    pendingCompletedChapter: pendingCompletedChapter?.commit.chapter ?? null,
    isSavingChapter,
    hasUnreadSavedChapter: Boolean(unreadSavedSessionId),
    handleReloadSavedChapter,
    pendingSaveAsNewSession: Boolean(pendingCompletedChapter?.requiresNewSession),
    pendingSaveUnknown: pendingCompletedChapter?.saveEvidence === 'unknown',
    handleSavePendingAsNewSession,
    handleRetrySaveChapter,
    handleExportPendingChapter,
    handleDiscardPendingChapter,
    storageError,
    actionError,
    notice,
    sessions,
    activeSession: displayActiveSession,
    chapters: displayChapters,
    latestActiveChapter: displayLatestActiveChapter,
    selectedChapter: displaySelectedChapter,
    selectedChapterIsLatest,
    selectedChapterId,
    setSelectedChapterId: (id: string | null) => { viewEpochRef.current += 1; setTruncatedChapterText(''); sessionReaderRef.current?.invalidate(); setSelectedChapterId(id); },
    isGenerating,
    generatingAction,
    streamingMarkdown,
    truncatedChapterText,
    resultSectionRef,
    streamSoftTimeoutWarning,
    streamCardSnapshot,
    streamChapterIndex,
    isRefreshingSummary,
    isDeletingSession,
    isCooldown,
    remainingTime,
    providerCooldownMode,
    otherRemainingTime,
    draftChapterPlanMode,
    setDraftChapterPlanMode,
    draftChapterPlanInput,
    setDraftChapterPlanInput,
    draftChapterPlan,
    draftChapterPlanInputError,
    scenarioChapterPlanConfig,
    activeChapterProgressText,
    activeChapterPlanSourceLabel,
    hasReachedActiveChapterPlanLimit,
    canStartFromArena: startSessionCheck.canStart,
    startDisabledReason: startSessionCheck.reason,
    continueDisabledReason,
    branchDisabledReason,
    selectedBranchDisabledReason,
    selectedRewriteDisabledReason,
    selectedDeleteDisabledReason,
    stopGeneration,
    handleStartSession,
    handleContinueSession,
    handleBranchSession,
    handleBranchSelectedChapter,
    handleRewriteLastChapter,
    handleRewriteSelectedChapter,
    handleDeleteSelectedChapter,
    handleSelectSession,
    handleDeleteSession,
    deleteSessionTarget, deleteSessionPreparing, deleteSessionBusy, deleteSessionMode, deleteSessionMessage,
    deleteSessionDialogOpen, deleteSessionNotice,
    chapterDeletionNotice, chapterDeletionPending, chapterDeletionBusy, handleObserveChapterDeletion,
    deleteSessionBlocksActive: (deleteSessionMode === 'unknown' && !!deleteSessionTarget && deleteSessionTarget.id === displayActiveSession?.id)
      || (chapterDeletionPending && chapterDeletionRef.current?.commit.session.id === displayActiveSession?.id),
    handleCancelDeleteSession, handleConfirmDeleteSession, handleObserveDeleteSession, handleExportDeleteSession,
    handleRefreshSessionDirectory: async () => {
      try { await refreshSessionList(); setActionError(null); }
      catch (error) { setActionError(normalizeErrorMessage(error, '目录刷新失败，请稍后重读。')); }
    },
    handleExportMarkdown,
  };
}
