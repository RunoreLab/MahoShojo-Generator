'use client';

import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { RotateCw } from 'lucide-react';
import { getAuthSnapshot, subscribeAuthSnapshot } from '@/lib/auth-client-store';

import { ProviderCooldownNotice } from '@/components/ai/ProviderCooldownNotice';
import { TokenIndicator } from '@/components/shared/TokenIndicator';
import { formatDateTime } from '@/lib/constants';
import { CollapsibleSection } from '@/components/shared/CollapsibleSection';
import { StreamStopButton } from '@/components/shared/StreamStopButton';
import { limitNarrativeHistoryEntriesForPrompt } from '@/lib/narrative-history';
import { buildCustomProviderRequestPayload } from '@/lib/ai/custom-provider';
import { ARENA_ESTIMATED_PROMPT_TOKEN_BUDGETS } from '@/lib/arena/resource-budget';

import { useBattleStore } from '../stores/useBattleStore';
import { useBattleEngine } from '../hooks/useBattleEngine';
import { BattleStoreState } from '../types';
import { NarrativeHistoryModal } from './NarrativeHistoryModal';
import { useNarrativeHistoryStore } from '../stores/useNarrativeHistoryStore';
import { useNarrativeDraftsStore } from '../stores/useNarrativeDraftsStore';
import { resolveArenaRoomGenerationAction } from '../multiplayer/generation-bridge';
import { GenerationActionButton } from '@mahoshojo/ui-web/generation-actions';
import { useArenaRoomContext } from '../multiplayer/useArenaRoom';
import { ArenaRoomGenerationPreflightDialog } from '../multiplayer/ArenaRoomGenerationPreflightDialog';
import { ArenaUnconfirmedCancelDialog } from './ArenaUnconfirmedCancelDialog';

const normalizeArenaHistoryReadLimitForEstimate = (value: unknown): number | null => {
  if (value === null) return null;
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.max(1, Math.floor(value));
  }
  return 3;
};

const normalizeNarrativeHistoryReadLimitForEstimate = (value: unknown): number | null => {
  if (value === null) return null;
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.max(1, Math.floor(value));
  }
  return 10;
};

const trimArenaHistoryEntriesForEstimate = (
  entries: unknown[],
  otherParticipantNames: string[],
  isPureBattle: boolean,
  limit: number | null
): unknown[] => {
  let relevantEntries = entries.filter((entry) => entry && typeof entry === 'object');

  if (isPureBattle) {
    relevantEntries = relevantEntries.filter((entry) => {
      const metadata = (entry as any)?.metadata;
      return !metadata?.user_guidance && !metadata?.scenario_title;
    });
  }

  relevantEntries.sort((a, b) => {
    const aParticipants = Array.isArray((a as any)?.participants) ? (a as any).participants : [];
    const bParticipants = Array.isArray((b as any)?.participants) ? (b as any).participants : [];
    const aIsRelevant = aParticipants.some((p: unknown) => typeof p === 'string' && otherParticipantNames.includes(p));
    const bIsRelevant = bParticipants.some((p: unknown) => typeof p === 'string' && otherParticipantNames.includes(p));
    if (aIsRelevant && !bIsRelevant) return -1;
    if (!aIsRelevant && bIsRelevant) return 1;

    const aId = typeof (a as any)?.id === 'number' && Number.isFinite((a as any).id) ? (a as any).id : 0;
    const bId = typeof (b as any)?.id === 'number' && Number.isFinite((b as any).id) ? (b as any).id : 0;
    return bId - aId;
  });

  if (limit === null) return relevantEntries;
  if (typeof limit === 'number' && limit > 0) return relevantEntries.slice(0, limit);
  return relevantEntries.slice(0, 20);
};

const trimArenaHistoryForEstimate = (
  history: unknown,
  otherParticipantNames: string[],
  isPureBattle: boolean,
  limit: number | null
): unknown => {
  if (!history || typeof history !== 'object') return history;
  const rawEntries = (history as any).entries;
  if (!Array.isArray(rawEntries)) return history;
  const trimmedEntries = trimArenaHistoryEntriesForEstimate(rawEntries, otherParticipantNames, isPureBattle, limit);
  return { ...(history as Record<string, unknown>), entries: trimmedEntries };
};

const buttonTextMap: Record<string, string> = {
  daily: '生成日常故事 (´｡• ᵕ •｡`) ♡',
  kizuna: '生成宿命对决 (๑•̀ㅂ•́)و✧',
  classic: '生成独家新闻 _φ(❐_❐✧',
  scenario: '开始演绎情景 (´｡• ᵕ •｡`)',
};

export function BattleActions({ showAdvancedUtilities = true }: { showAdvancedUtilities?: boolean }) {
  const arenaRoomRuntime = useArenaRoomContext();
  const {
    handleGenerate,
    stopGeneration,
    confirmGenerateAfterUnconfirmedCancel,
    unconfirmedCancelPrompt,
    dismissUnconfirmedCancelPrompt,
    isGenerating,
    isRecoveringArenaGeneration,
    arenaGenerationConnectionState,
    arenaGenerationStatusNotice,
    isCooldown,
    remainingTime,
    providerCooldownMode,
    otherRemainingTime,
    streamSoftTimeoutWarning,
    arenaRoomGenerationPreflight,
    resolveArenaRoomGenerationPreflight,
  } = useBattleEngine();
  const useBattleSelector = <T,>(selector: (state: BattleStoreState) => T) => useBattleStore(selector);
  const strictRandom = useBattleSelector((state) => state.strictRandomMatchEnabled);
  const combatants = useBattleSelector((state) => state.combatants);
  const battleMode = useBattleSelector((state) => state.battleMode);
  const generationMode = useBattleSelector((state) => state.generationMode);
  const scenario = useBattleSelector((state) => state.scenario);
  const auxScenarios = useBattleSelector((state) => state.auxScenarios);
  const selectedLanguage = useBattleSelector((state) => state.selectedLanguage);
  const storyLength = useBattleSelector((state) => state.storyLength);
  const settings = useBattleSelector((state) => state.settings);
  const teamsState = useBattleSelector((state) => state.teams);
  const userProviderConfig = useBattleSelector((state) => state.userProviderConfig);
  const [showNarrativeModal, setShowNarrativeModal] = useState(false);
  const draftCount = useNarrativeDraftsStore((state) => new Set([...state.drafts, ...state.conflictingDrafts, ...state.unsavedDrafts, ...(state.candidate ? [state.candidate] : [])].map(draft => draft.requestId)).size);
  const draftAuth = useSyncExternalStore(subscribeAuthSnapshot, getAuthSnapshot, getAuthSnapshot);
  const draftScope = draftAuth.loading ? null : draftAuth.user ? `account:${draftAuth.user.id}` : 'anonymous';
  useLayoutEffect(() => {
    const store = useNarrativeDraftsStore.getState();
    store.clearCandidate();
    store.setScope(draftScope);
    store.loadDrafts();
  }, [draftScope, draftAuth.identityEpoch]);
  useEffect(() => {
    const observe = (event: StorageEvent) => { if (event.key === null || event.key.startsWith('arena-narrative-drafts')) useNarrativeDraftsStore.getState().observeStorage(event.newValue); };
    window.addEventListener('storage', observe);
    return () => window.removeEventListener('storage', observe);
  }, []);
  const narrativeCount = useNarrativeHistoryStore((state) => state.entries.length);
  const narrativeLastUpdatedAt = useNarrativeHistoryStore((state) => state.lastUpdatedAt);
  const narrativeEntries = useNarrativeHistoryStore((state) => state.entries);
  const roomAction = arenaRoomRuntime
    ? resolveArenaRoomGenerationAction(arenaRoomRuntime.state)
    : { inRoom: false, canStart: true, canRetry: false, reason: null } as const;
  const roomPanel = arenaRoomRuntime?.panelUi ?? null;
  const roomSession = arenaRoomRuntime?.state.session ?? null;
  const isRoomHost = roomSession?.self.role === 'host';
  const pendingProposalCount = isRoomHost && roomSession
    ? roomSession.snapshot.proposals.length
    : 0;
  const hostConfigNeedsAttention = Boolean(arenaRoomRuntime && (
    arenaRoomRuntime.state.configPublishResultUnknown
    || arenaRoomRuntime.hostReconciliation?.state.kind === 'conflicted'
    || arenaRoomRuntime.hostReconciliation?.state.kind === 'error'
  ));
  const customProviderPayload = buildCustomProviderRequestPayload(userProviderConfig);
  const promptFundingMode = customProviderPayload?.providerId === 'system' || !customProviderPayload
    ? 'hosted-system'
    : 'hosted-byok';
  const maxEstimatedPromptTokens = ARENA_ESTIMATED_PROMPT_TOKEN_BUDGETS[promptFundingMode];
  const promptBudgetLabel = promptFundingMode === 'hosted-byok'
    ? 'Hosted BYOK 应用预算'
    : '当前默认渠道应用预算';

  const estimatePayloadText = (() => {
    const readableCombatants = combatants.filter((item): item is any => 'data' in item);
    const allNames: string[] = readableCombatants
      .map((combatant) => {
        const name = combatant?.data?.codename || combatant?.data?.name;
        return typeof name === 'string' ? name.trim() : '';
      })
      .filter((name) => Boolean(name));
    const isPureBattle =
      !settings.userGuidance?.trim() &&
      !(battleMode === 'scenario' && scenario?.content) &&
      !(battleMode === 'scenario' && auxScenarios.length > 0);
    const arenaHistoryReadLimitForEstimate =
      settings.readArenaHistory && !settings.isArenaHistoryUnlimited
        ? normalizeArenaHistoryReadLimitForEstimate(settings.readArenaHistoryLimit)
        : settings.readArenaHistory
          ? null
          : undefined;
    const narrativeHistoryReadLimitForEstimate =
      settings.readNarrativeHistory && !settings.isNarrativeHistoryUnlimited
        ? normalizeNarrativeHistoryReadLimitForEstimate(settings.readNarrativeHistoryLimit)
        : settings.readNarrativeHistory
          ? null
          : undefined;

    const combatantPayload = readableCombatants.map((combatant) => {
      const raw = combatant.data;
      if (!raw || typeof raw !== 'object') {
        return { type: combatant.type, data: raw, teamId: typeof combatant.teamId === 'number' ? combatant.teamId : null };
      }
      const clone: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
      if (!settings.readArenaHistory) delete clone.arena_history;
      if (!settings.readCurrentState) delete clone.current_state;
      if (settings.readArenaHistory && 'arena_history' in clone) {
        const name = typeof (raw as any)?.codename === 'string' ? (raw as any).codename.trim() : (raw as any)?.name;
        const characterName = typeof name === 'string' ? name.trim() : '';
        const otherNames = characterName ? allNames.filter((n) => n !== characterName) : allNames;
        clone.arena_history = trimArenaHistoryForEstimate(
          clone.arena_history,
          otherNames,
          isPureBattle,
          typeof arenaHistoryReadLimitForEstimate === 'undefined' ? 3 : arenaHistoryReadLimitForEstimate
        );
      }
      return { type: combatant.type, data: clone, teamId: typeof combatant.teamId === 'number' ? combatant.teamId : null };
    });

    const teams: Record<number, string[]> = {};
    const teamNamesById = new Map<number, string>(
      teamsState.map((team) => [team.id, typeof team.name === 'string' ? team.name.trim() : ''] as const)
    );

    readableCombatants.forEach((combatant) => {
      const teamId = combatant.teamId;
      if (!teamId) return;
      const name = combatant.data?.codename || combatant.data?.name || '';
      if (!name) return;
      if (!teams[teamId]) teams[teamId] = [];
      teams[teamId].push(name);
    });

    const teamNames: Record<number, string> = {};
    Object.keys(teams).forEach((key) => {
      const teamId = Number(key);
      const name = teamNamesById.get(teamId);
      if (name) teamNames[teamId] = name;
    });

    const narrativeHistoryPayload = settings.readNarrativeHistory
      ? (() => {
        const ordered = narrativeEntries.filter((entry) => typeof entry?.content === 'string' && entry.content.trim());
        const limited = limitNarrativeHistoryEntriesForPrompt(ordered, narrativeHistoryReadLimitForEstimate);

        return limited.map((entry) => ({ title: entry.title, content: entry.content }));
      })()
      : undefined;

    const payload: Record<string, unknown> = {
      mode: battleMode,
      language: selectedLanguage,
      storyLength,
      userGuidance: settings.userGuidance,
      readArenaHistory: settings.readArenaHistory,
      arenaHistoryReadLimit: arenaHistoryReadLimitForEstimate,
      readCurrentState: settings.readCurrentState,
      readNarrativeHistory: settings.readNarrativeHistory,
      narrativeHistoryReadLimit: narrativeHistoryReadLimitForEstimate,
      narrativeHistory: narrativeHistoryPayload,
      combatants: combatantPayload,
      ...(battleMode === 'scenario' ? { scenario: scenario.content } : {}),
      ...(battleMode === 'scenario' && auxScenarios.length > 0 ? { auxScenarios: auxScenarios.map((s) => s.content) } : {}),
      ...(Object.keys(teams).length > 0 ? { teams, ...(Object.keys(teamNames).length > 0 ? { teamNames } : {}) } : {}),
    };

    try {
      return JSON.stringify(payload);
    } catch {
      return '';
    }
  })();

  const getButtonText = () => {
    if (roomAction.inRoom && roomAction.reason === 'member') return '等待房主开始生成';
    if (roomAction.inRoom && roomAction.reason === 'unknown') return '正在确认上次启动结果…';
    if (roomAction.inRoom && roomAction.reason === 'config-unknown') return '正在确认房间配置发布…';
    if (roomAction.inRoom && roomAction.reason === 'recovery') return '确认并重试同一次启动';
    if (roomAction.inRoom && roomAction.reason === 'connection') return '等待房间重新连接…';
    if (roomAction.inRoom && roomAction.reason === 'active') return '房间战报生成中…';
    if (isCooldown) return `记者赶稿中...请等待 ${remainingTime} 秒`;
    if (isGenerating) {
      if (isRecoveringArenaGeneration) return '正在恢复上一场战报…';
      if (arenaGenerationConnectionState === 'cancelling') return '正在停止生成…';
      switch (battleMode) {
        case 'daily':
          return '撰写日常逸闻中... (｡･ω･｡)ﾉ';
        case 'kizuna':
          return '描绘宿命对决中... (ง •̀_•́)ง';
        case 'classic':
          return '推演激烈战斗中... (ง •̀_•́)ง';
        case 'scenario':
          return '演绎指定剧本中... (｡･ω･｡)ﾉ';
        default:
          return '生成中...';
      }
    }
    return buttonTextMap[battleMode] || '生成战报';
  };

  return (
    <>
      <ArenaRoomGenerationPreflightDialog
        isOpen={arenaRoomGenerationPreflight !== null}
        reasons={arenaRoomGenerationPreflight?.reasons ?? []}
        canPublish={arenaRoomGenerationPreflight?.canPublish ?? false}
        canConfirmStart={arenaRoomGenerationPreflight?.canConfirmStart ?? false}
        pendingProposalCount={arenaRoomGenerationPreflight?.pendingProposalCount ?? 0}
        busy={arenaRoomGenerationPreflight?.busy ?? false}
        onChoice={resolveArenaRoomGenerationPreflight}
      />
      <ArenaUnconfirmedCancelDialog
        isOpen={unconfirmedCancelPrompt !== null && !roomAction.inRoom}
        connectionState={unconfirmedCancelPrompt?.state ?? null}
        isCooldown={isCooldown}
        remainingTime={remainingTime}
        isGenerating={isGenerating}
        onConfirm={confirmGenerateAfterUnconfirmedCancel}
        onClose={dismissUnconfirmedCancelPrompt}
      />
      {strictRandom && !roomAction.inRoom && !isGenerating && (
        <div className="mb-3 rounded-xl border border-dashed border-purple-300 bg-purple-50 p-3 text-sm text-purple-900">
          <strong>？ 随机排位对手</strong>
          <p>开始生成后匹配。锁定即扣 1 次，离开后比赛继续。</p>
        </div>
      )}
      <div className="flex items-center justify-center gap-2 flex-wrap">
        <button
          onClick={() => handleGenerate()}
          disabled={
            isGenerating ||
            isCooldown ||
            (roomAction.inRoom && !roomAction.canStart && !roomAction.canRetry) ||
            (!roomAction.inRoom && (strictRandom ? combatants.length !== 1 : battleMode === 'daily' || battleMode === 'scenario'
              ? combatants.length < 1
              : combatants.length < 2))
          }
          className="generate-button"
        >
          {strictRandom && !roomAction.inRoom && !isGenerating ? '开始生成 · 随机排位' : getButtonText()}
        </button>
        {isGenerating && generationMode === 'stream' && !roomAction.inRoom ? (
          <StreamStopButton
            onClick={stopGeneration}
            disabled={arenaGenerationConnectionState === 'cancelling'}
            label={
              arenaGenerationConnectionState === 'cancelling'
                ? '正在停止…'
                : isRecoveringArenaGeneration
                  ? '放弃恢复'
                  : strictRandom ? '离开观看' : '停止生成'
            }
          />
        ) : null}
      </div>
      {arenaGenerationStatusNotice && !roomAction.inRoom ? (
        <div
          className="mt-2 rounded-lg border border-(--app-border) bg-(--app-surface) px-3 py-2 text-center text-xs text-(--app-text)"
          role="status"
          aria-live="polite"
          aria-atomic="true"
          data-arena-generation-status="true"
        >
          <div className="font-medium">{arenaGenerationStatusNotice}</div>
          {!isGenerating && isCooldown ? (
            <div className="mt-1">生成通道冷却中，还需 {remainingTime} 秒；此倒计时与服务器停止确认分别计算。</div>
          ) : null}
          {arenaGenerationConnectionState === 'cancel_unconfirmed' ? (
            <div className="mt-2">
              <div>重新生成会创建新任务，上一场可能仍在运行并产生费用。</div>
              <GenerationActionButton
                variant="secondary"
                className="mt-2"
                disabled={isCooldown || isGenerating}
                onClick={confirmGenerateAfterUnconfirmedCancel}
              >
                <RotateCw className="mr-1 inline-block h-4 w-4" aria-hidden="true" />
                确认风险并重新生成
              </GenerationActionButton>
            </div>
          ) : null}
          {isRecoveringArenaGeneration ? (
            <div className="mt-1">
              上一场战报可能仍在服务器生成。点击“放弃恢复”会请求停止这场生成；如果服务器暂时无法确认，生成可能仍在后台继续。
            </div>
          ) : null}
        </div>
      ) : null}
      {roomPanel && isRoomHost ? (
        <div className="mt-2 flex items-center justify-center gap-2 flex-wrap">
          <button
            type="button"
            className={`generate-button${hostConfigNeedsAttention ? ' border-amber-500' : ''}`}
            onClick={() => roomPanel.setConfigOpen(true)}
          >
            {hostConfigNeedsAttention ? '房间配置（需处理）' : '房间配置'}
          </button>
          <button
            type="button"
            className="generate-button relative"
            aria-label={pendingProposalCount > 0 ? `房间提案，${pendingProposalCount} 个待处理` : '房间提案'}
            onClick={() => roomPanel.setProposalsOpen(true)}
          >
            房间提案
            {pendingProposalCount > 0 ? (
              <span
                aria-hidden="true"
                className="absolute -right-2 -top-2 inline-flex min-h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-[11px] font-bold leading-none text-white ring-2 ring-white dark:ring-gray-900"
              >
                {pendingProposalCount > 99 ? '99+' : pendingProposalCount}
              </span>
            ) : null}
          </button>
        </div>
      ) : null}
      {isGenerating && generationMode === 'stream' && streamSoftTimeoutWarning ? (
        <div
          className="mt-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-center text-xs text-amber-900"
          role="status"
        >
          ⚠️ {streamSoftTimeoutWarning}
        </div>
      ) : null}
      <ProviderCooldownNotice
        currentMode={providerCooldownMode}
        currentIsCooldown={isCooldown}
        otherRemainingTime={otherRemainingTime}
        className="mt-2 text-center text-xs text-amber-700"
      />

      {showAdvancedUtilities ? (
        <>
          <CollapsibleSection
            title="高级：叙事历史 / 上下文估算"
            description="当生成失败或耗时过长时，建议从这里开始排查"
            defaultOpen={false}
            storageKey="arena.section.generateAdvanced.open"
            className="mt-3"
          >
            <div className="flex w-full items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => setShowNarrativeModal(true)}
                className="battle-lite-tonal-button w-full max-w-full rounded-lg px-3 py-2 text-sm break-words whitespace-normal text-center sm:w-auto"
                disabled={isGenerating}
                title="查看/编辑叙事历史记录"
              >
                叙事历史：正式 {narrativeCount} 条 · 未完成草稿 {draftCount} 条{narrativeLastUpdatedAt ? `｜${formatDateTime(narrativeLastUpdatedAt)}` : ''}
              </button>
            </div>

            <TokenIndicator
              text={estimatePayloadText}
              maxTokens={maxEstimatedPromptTokens}
              warnTokens={Math.round(maxEstimatedPromptTokens * 0.8)}
              budgetLabel={promptBudgetLabel}
              warningText="⚠️ 预计上下文较长，可能更易超时/失败。可尝试关闭“叙事历史读取”或“历战记录读取”，或减少历史条目/参战角色。"
            />
          </CollapsibleSection>

          <NarrativeHistoryModal isOpen={showNarrativeModal} onClose={() => setShowNarrativeModal(false)} />
        </>
      ) : null}
    </>
  );
}
