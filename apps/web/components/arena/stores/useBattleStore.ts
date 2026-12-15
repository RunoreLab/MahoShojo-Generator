'use client';

import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { WebPackageRefSchema } from '@mahoshojo/contracts/web-package';
import { getCombatantCardLibrarySelectionId } from '@mahoshojo/domain/arena-file-parser';

import {
  BattleStoreState,
  BattleSettings,
  type CombatantIdentifier,
  type ArenaGenerationRepairContext,
  isCombatantLimitReached,
  MAX_COMBATANTS,
  ScenarioState,
} from '../types';
import {
  DEFAULT_BATTLE_REPORT_CARD_WIDTH_MODE,
  DEFAULT_BATTLE_REPORT_CARD_WIDTH_PX,
} from '../utils/battleReportCardWidth';
import {
  appendAdjudicationEventsFromSource,
  applyAdjudicationEventSourceRemoval,
  getCombatantAdjudicationSourceKey,
  getScenarioAdjudicationSourceKey,
  matchesArenaCombatantIdentifier,
  removeAdjudicationEventsForKeys,
} from '@/lib/arena/adjudication-events';
import {
  ARENA_ADJUDICATION_DRAFT_VERSION,
  createArenaAdjudicationDraft,
  restoreArenaAdjudicationDraft,
} from '@/lib/arena/adjudication-draft-persistence';
import { canAddArenaReferenceItems } from '@/lib/arena/resource-budget';
import { randomUUID } from '@/lib/crypto';
import { createHydrationSafeJsonStorage } from '@/lib/zustand-persist-storage';
import {
  collectUsedQuestionnaireSelectionIds,
  ensureQuestionnaireSelectionId,
  removeQuestionnaireSelection,
  setQuestionnaireSelectionLore,
} from '@mahoshojo/domain/questionnaire-selection';

/** 仅供 roster 展示/操作使用；不持久化，也不覆盖原始文件名。 */
export const getArenaRosterCombatantKey = (combatant: BattleStoreState['combatants'][number]): string => {
  const libraryId = getCombatantCardLibrarySelectionId(combatant);
  return JSON.stringify(libraryId
    ? ['library', libraryId]
    : 'id' in combatant ? ['placeholder', combatant.id]
      : combatant.isPreset ? ['preset', combatant.filename] : ['file', combatant.filename]);
};

const matchesLegacyCombatantFilename = (item: BattleStoreState['combatants'][number], identifier: string): boolean =>
  item.filename === identifier
  && !('cardLibrarySelectionId' in item && item.cardLibrarySelectionId === getCombatantCardLibrarySelectionId(item));

const buildCombatantIdentifierMatcher = (
  identifier: CombatantIdentifier,
  legacyMatch: (item: BattleStoreState['combatants'][number], value: string) => boolean = matchesArenaCombatantIdentifier,
) => (item: BattleStoreState['combatants'][number]) => typeof identifier === 'string'
  ? legacyMatch(item, identifier)
  : getArenaRosterCombatantKey(item) === identifier.rosterKey;

const cloneGenerationRepairContext = (
  context: ArenaGenerationRepairContext | null,
): ArenaGenerationRepairContext | null => {
  if (!context) return null;
  const customProvider = context.customProvider;
  return {
    generationId: context.generationId,
    ...(context.scenario !== undefined ? { scenario: structuredClone(context.scenario) } : {}),
    customProvider: customProvider ? {
      ...customProvider,
      ...(customProvider.generationOverrides ? {
        generationOverrides: {
          ...customProvider.generationOverrides,
          ...(customProvider.generationOverrides.thinking ? {
            thinking: { ...customProvider.generationOverrides.thinking },
          } : {}),
        },
      } : {}),
    } : null,
  };
};

const defaultScenario: ScenarioState = {
  content: null,
  fileName: null,
  isNative: false,
  isPreset: false,
};

const defaultSettings: BattleSettings = {
  readArenaHistory: true,
  readArenaHistoryLimit: 3,
  isArenaHistoryUnlimited: false,
  writeArenaHistory: true,
  readCurrentState: true,
  writeCurrentState: true,
  readNarrativeHistory: false,
  readNarrativeHistoryLimit: 10,
  isNarrativeHistoryUnlimited: false,
  writeNarrativeHistory: false,
  streamTransport: 'sse',
  userGuidance: '',
  battleReportCardWidthMode: DEFAULT_BATTLE_REPORT_CARD_WIDTH_MODE,
  battleReportCardWidthPx: DEFAULT_BATTLE_REPORT_CARD_WIDTH_PX,
};

const createStorage = (): Storage => {
  if (typeof window !== 'undefined' && window.localStorage) {
    return window.localStorage;
  }
  // 服务器端渲染时使用 noop storage
  return {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined,
    clear: () => undefined,
    key: () => null,
    length: 0,
  };
};

export const useBattleStore = create<BattleStoreState>()(
  persist(
    (set) => ({
      combatants: [],
      teams: [],
      scenario: defaultScenario,
      auxScenarios: [],
      materials: [],
      selectedQuestionnaires: [],
      battleMode: 'classic',
      generationMode: 'stream',
      reportFormat: 'markdown',
      webPackageRef: null,
      resultReportFormat: 'markdown',
      resultContext: null,
      resultWebPackage: null,
      resultWebReady: false,
      arenaFreeRankingEnabled: false,
      strictRandomMatchEnabled: false,
      isStreaming: false,
      streamingMarkdown: null,
      streamReporterInfo: null,
      streamUserGuidance: null,
      streamCharacterGuidances: null,
      streamAiUsage: null,
      streamAiModel: null,
      streamNarrativeHistoryReadCount: null,
      streamReasoning: null,
      streamUpdateMetaDebug: null,
      streamSoftTimeoutWarning: null,
      latestAiImpacts: null,
      storyLength: 'default',
      customStoryLength: '',
      selectedLanguage: 'zh-CN',
      lastGenerationId: null,
      lastGenerationRepairContext: null,
      repairAppliedGenerationId: null,
      settings: defaultSettings,
      adjudicationEvents: [],
      adjudicationResults: null,
      newsReport: null,
      updatedCombatants: [],
      error: null,
      isGenerating: false,
      arenaGenerationConnectionState: null,
      arenaGenerationCancellationRequestId: null,
      isRedoingUpdates: false,
      isCombatantMutationPending: false,
      isMatching: null,
      loadingPreset: null,
      userProviderConfig: null,

      setBattleMode: (mode) => set({ battleMode: mode }),
      setGenerationMode: (mode) => set({ generationMode: mode }),
      setReportFormat: (reportFormat) => set((state) => ({ reportFormat, webPackageRef: reportFormat === 'web' ? state.webPackageRef : null })),
      setWebPackageRef: (webPackageRef) => set({ webPackageRef }),
      setResultWebPackage: (resultWebPackage) => set({ resultWebPackage }),
      setResultReportFormat: (resultReportFormat) => set({ resultReportFormat }),
      setResultWebReady: (resultWebReady) => set({ resultWebReady }),
      setArenaFreeRankingEnabled: (enabled) => set({ arenaFreeRankingEnabled: enabled }),
      setStrictRandomMatchEnabled: (enabled) => set({ strictRandomMatchEnabled: enabled }),
      setIsStreaming: (stateValue) => set({ isStreaming: stateValue }),
      setStreamingMarkdown: (markdown) => set({ streamingMarkdown: markdown }),
      setStreamReporterInfo: (info) => set({ streamReporterInfo: info }),
      setStreamUserGuidance: (guidance) => set({ streamUserGuidance: guidance }),
      setStreamCharacterGuidances: (guidances) => set({ streamCharacterGuidances: guidances }),
      setStreamAiUsage: (usage) => set({ streamAiUsage: usage }),
      setStreamAiModel: (model) => set({ streamAiModel: model }),
      setStreamNarrativeHistoryReadCount: (count) => set({ streamNarrativeHistoryReadCount: count }),
      setStreamReasoning: (reasoning) => set({ streamReasoning: reasoning }),
      setStreamUpdateMetaDebug: (debug) => set({ streamUpdateMetaDebug: debug }),
      setStreamSoftTimeoutWarning: (warning) => set({ streamSoftTimeoutWarning: warning }),
      setLatestAiImpacts: (impacts) => set({ latestAiImpacts: impacts }),
      setStoryLength: (storyLength) => set({ storyLength }),
      setCustomStoryLength: (customStoryLength) => set({ customStoryLength }),
      setSelectedLanguage: (selectedLanguage) => set({ selectedLanguage }),
      setLastGenerationId: (lastGenerationId) => set((state) => ({
        lastGenerationId,
        lastGenerationRepairContext:
          state.lastGenerationRepairContext?.generationId === lastGenerationId
            ? state.lastGenerationRepairContext
            : null,
        repairAppliedGenerationId:
          state.repairAppliedGenerationId === lastGenerationId
            ? state.repairAppliedGenerationId
            : null,
      })),
      setLastGenerationRepairContext: (context) => set((state) => {
        const clonedContext = cloneGenerationRepairContext(context);
        const lastGenerationId = clonedContext?.generationId ?? null;
        return {
          lastGenerationId,
          lastGenerationRepairContext: clonedContext,
          repairAppliedGenerationId:
            state.repairAppliedGenerationId === lastGenerationId
              ? state.repairAppliedGenerationId
              : null,
        };
      }),
      setRepairAppliedGenerationId: (repairAppliedGenerationId) => set({
        repairAppliedGenerationId,
      }),
      updateSettings: (incoming) =>
        set((state) => ({
          settings: {
            ...state.settings,
            ...incoming,
          },
        })),

      addCombatant: (combatant) =>
        set((state) => {
          if (isCombatantLimitReached(state.combatants.length, MAX_COMBATANTS)) {
            return state;
          }
          return { combatants: [...state.combatants, combatant] };
        }),

      removeCombatant: (identifier) =>
        set((state) => {
          const removed = state.combatants.filter(buildCombatantIdentifierMatcher(identifier));
          const combatants = state.combatants.filter((item) => !removed.includes(item));
          const retainedKeys = new Set(combatants.map(getCombatantAdjudicationSourceKey));
          const removedKeys = removed.flatMap((item) => {
            const key = getCombatantAdjudicationSourceKey(item);
            // Typed preset removal must not claim a remaining upload's fallback file source.
            const retainedPresetFallback = typeof identifier !== 'string' && 'data' in item && item.isPreset
              && !item.adjudicationSourceKey?.trim() && retainedKeys.has(key);
            return key && !retainedPresetFallback ? [key] : [];
          });
          return {
            combatants,
            adjudicationEvents: removedKeys.length > 0
              ? removeAdjudicationEventsForKeys(state.adjudicationEvents, removedKeys)
              : state.adjudicationEvents,
          };
        }),

      setCombatants: (combatants) => set({ combatants }),
      moveCombatant: (fromIndex, toIndex) =>
        set((state) => {
          const current = state.combatants;
          if (fromIndex === toIndex) return state;
          if (fromIndex < 0 || fromIndex >= current.length) return state;
          if (toIndex < 0 || toIndex >= current.length) return state;

          const next = [...current];
          const [moved] = next.splice(fromIndex, 1);
          next.splice(toIndex, 0, moved!);
          return { combatants: next };
        }),
      clearCombatants: () =>
        set((state) => {
          const removedKeys = state.combatants.map(getCombatantAdjudicationSourceKey).filter(Boolean);
          return {
            combatants: [],
            teams: [],
            adjudicationEvents: removedKeys.length > 0
              ? removeAdjudicationEventsForKeys(state.adjudicationEvents, removedKeys)
              : state.adjudicationEvents,
          };
        }),

      updateCombatantTeam: (identifier, teamId) =>
        set((state) => {
          const matches = buildCombatantIdentifierMatcher(identifier, (item, value) =>
            ('id' in item && item.id === value) || matchesLegacyCombatantFilename(item, value));
          return {
            combatants: state.combatants.map((combatant) => matches(combatant)
              ? { ...combatant, teamId: !teamId ? undefined : teamId }
              : combatant),
          };
        }),

      updateCombatantCharacterGuidance: (identifier, guidance) =>
        set((state) => {
          const matches = buildCombatantIdentifierMatcher(identifier, matchesLegacyCombatantFilename);
          return {
            combatants: state.combatants.map((combatant) => 'data' in combatant && matches(combatant)
              ? { ...combatant, characterGuidance: guidance }
              : combatant),
          };
        }),

      addTeam: (name) => {
        let createdId = 1;
        set((state) => {
          const maxId = state.teams.reduce((max, team) => Math.max(max, team.id), 0);
          createdId = maxId + 1;
          const trimmedName = typeof name === 'string' ? name.trim() : '';
          const nextTeam = {
            id: createdId,
            name: trimmedName || `分队 ${createdId}`,
            isCollapsed: false,
          };
          return { teams: [...state.teams, nextTeam] };
        });
        return createdId;
      },

      removeTeam: (teamId) =>
        set((state) => ({
          teams: state.teams.filter((team) => team.id !== teamId),
          combatants: state.combatants.map((combatant) => {
            if (combatant.teamId !== teamId) return combatant;
            return { ...combatant, teamId: undefined };
          }),
        })),

      renameTeam: (teamId, name) =>
        set((state) => ({
          teams: state.teams.map((team) =>
            team.id === teamId ? { ...team, name: name.trim().slice(0, 50) || `分队 ${teamId}` } : team
          ),
        })),

      toggleTeamCollapsed: (teamId) =>
        set((state) => ({
          teams: state.teams.map((team) => (team.id === teamId ? { ...team, isCollapsed: !team.isCollapsed } : team)),
        })),

      setScenario: (scenario) =>
        set((state) => {
          const previousSourceKey = getScenarioAdjudicationSourceKey(state.scenario);
          const nextEvents = previousSourceKey
            ? applyAdjudicationEventSourceRemoval(state.adjudicationEvents, previousSourceKey)
            : state.adjudicationEvents;
          return {
            scenario,
            adjudicationEvents: nextEvents,
          };
        }),
      clearScenario: () =>
        set((state) => {
          const previousSourceKey = getScenarioAdjudicationSourceKey(state.scenario);
          return {
            scenario: defaultScenario,
            adjudicationEvents: previousSourceKey
              ? applyAdjudicationEventSourceRemoval(state.adjudicationEvents, previousSourceKey)
              : state.adjudicationEvents,
          };
        }),

      addAuxScenario: (scenario) =>
        set((state) => {
          if (!canAddArenaReferenceItems(state)) {
            return state;
          }
          return { auxScenarios: [...state.auxScenarios, scenario] };
        }),

      removeAuxScenario: (id) =>
        set((state) => {
          const removed = state.auxScenarios.filter((item) => item.id === id);
          const removedKeys = removed.map(getScenarioAdjudicationSourceKey).filter(Boolean);
          return {
            auxScenarios: state.auxScenarios.filter((item) => item.id !== id),
            adjudicationEvents: removedKeys.length > 0
              ? removeAdjudicationEventsForKeys(state.adjudicationEvents, removedKeys)
              : state.adjudicationEvents,
          };
        }),

      moveAuxScenario: (fromIndex, toIndex) =>
        set((state) => {
          const current = state.auxScenarios;
          if (fromIndex === toIndex) return state;
          if (fromIndex < 0 || fromIndex >= current.length) return state;
          if (toIndex < 0 || toIndex >= current.length) return state;

          const next = [...current];
          const [moved] = next.splice(fromIndex, 1);
          next.splice(toIndex, 0, moved!);
          return { auxScenarios: next };
        }),

      clearAuxScenarios: () =>
        set((state) => ({
          auxScenarios: [],
          adjudicationEvents: removeAdjudicationEventsForKeys(
            state.adjudicationEvents,
            state.auxScenarios.map(getScenarioAdjudicationSourceKey).filter(Boolean)
          ),
        })),
      setAuxScenarios: (scenarios) =>
        set((state) => {
          if (!canAddArenaReferenceItems({
            ...state,
            auxScenarios: [],
          }, scenarios.length)) {
            return state;
          }
          const nextKeys = new Set(scenarios.map(getScenarioAdjudicationSourceKey).filter(Boolean));
          const removedKeys = state.auxScenarios
            .map(getScenarioAdjudicationSourceKey)
            .filter((key) => key && !nextKeys.has(key));
          return {
            auxScenarios: scenarios,
            adjudicationEvents: removedKeys.length > 0
              ? removeAdjudicationEventsForKeys(state.adjudicationEvents, removedKeys)
              : state.adjudicationEvents,
          };
        }),

      addMaterial: (material) =>
        set((state) => {
          if (!canAddArenaReferenceItems(state)) {
            return state;
          }
          return { materials: [...state.materials, material] };
        }),

      removeMaterial: (id) =>
        set((state) => ({
          materials: state.materials.filter((item) => item.id !== id),
        })),

      moveMaterial: (fromIndex, toIndex) =>
        set((state) => {
          const current = state.materials;
          if (fromIndex === toIndex) return state;
          if (fromIndex < 0 || fromIndex >= current.length) return state;
          if (toIndex < 0 || toIndex >= current.length) return state;

          const next = [...current];
          const [moved] = next.splice(fromIndex, 1);
          next.splice(toIndex, 0, moved!);
          return { materials: next };
        }),

      clearMaterials: () => set({ materials: [] }),
      setMaterials: (materials) =>
        set((state) => (
          canAddArenaReferenceItems({ ...state, materials: [] }, materials.length)
            ? { materials }
            : state
        )),

      setAdjudicationEvents: (events) => set({ adjudicationEvents: events }),
      appendAdjudicationEvents: (events, sourceKey) =>
        set((state) => {
          const nextEvents = appendAdjudicationEventsFromSource(state.adjudicationEvents, events, sourceKey);
          return nextEvents === state.adjudicationEvents ? state : { adjudicationEvents: nextEvents };
        }),
      removeAdjudicationEventsBySource: (sourceKey) =>
        set((state) => ({
          adjudicationEvents: applyAdjudicationEventSourceRemoval(state.adjudicationEvents, sourceKey),
        })),
      clearAdjudicationEvents: () => set({ adjudicationEvents: [] }),
      setAdjudicationResults: (results) => set({ adjudicationResults: results }),

      setNewsReport: (report) => set({ newsReport: report }),
      setUpdatedCombatants: (list) => set({ updatedCombatants: list }),

      setError: (message) => set({ error: message }),
      setIsGenerating: (stateValue) => set({ isGenerating: stateValue }),
      setArenaGenerationConnectionState: (state) => set({ arenaGenerationConnectionState: state,
        ...(state === null ? { arenaGenerationCancellationRequestId: null } : {}) }),
      setIsRedoingUpdates: (stateValue) => set({ isRedoingUpdates: stateValue }),
      tryBeginCombatantMutation: () => {
        let acquired = false;
        set((state) => {
          if (state.isCombatantMutationPending) return state;
          acquired = true;
          return { isCombatantMutationPending: true };
        });
        return acquired;
      },
      endCombatantMutation: () => set({ isCombatantMutationPending: false }),
      setIsMatching: (target) => set({ isMatching: target }),
      setLoadingPreset: (filename) => set({ loadingPreset: filename }),
      setUserProviderConfig: (config) => set({ userProviderConfig: config }),

      addQuestionnaireSelection: (incoming) =>
        set((state) => {
          const questionnaireId = incoming.questionnaire?.id ?? '';
          const isDuplicate = state.selectedQuestionnaires.some((item) => {
            if (item.source !== incoming.source) return false;
            if (item.questionnaire?.id !== questionnaireId) return false;
            if (incoming.source === 'database') {
              return Boolean(incoming.dataCardId) && item.dataCardId === incoming.dataCardId;
            }
            return true;
          });
          if (isDuplicate) return state;
          if (!canAddArenaReferenceItems(state)) return state;

          const usedSelectionIds = collectUsedQuestionnaireSelectionIds(state.selectedQuestionnaires);

          const createSelectionSuffix = () => {
            try {
              return randomUUID();
            } catch {
              // ignore
            }
            return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
          };

          const ensured = ensureQuestionnaireSelectionId(incoming, usedSelectionIds, createSelectionSuffix);
          return { selectedQuestionnaires: [...state.selectedQuestionnaires, ensured] };
        }),

      removeQuestionnaireSelection: (selectionId) =>
        set((state) => ({
          selectedQuestionnaires: removeQuestionnaireSelection(state.selectedQuestionnaires, selectionId),
        })),

      setQuestionnaireSelections: (selections) =>
        set((state) => (
          canAddArenaReferenceItems({ ...state, selectedQuestionnaires: [] }, selections.length)
            ? { selectedQuestionnaires: selections }
            : state
        )),

      toggleQuestionnaireSelectionLore: (selectionId, enabled) =>
        set((state) => ({
          selectedQuestionnaires: setQuestionnaireSelectionLore(state.selectedQuestionnaires, selectionId, enabled),
        })),
    }),
    {
      name: 'arena-storage',
      storage: createHydrationSafeJsonStorage(createStorage),
      // SSR 与 hydration 首帧都使用默认状态；路由 boundary mount 后再读取 localStorage。
      skipHydration: true,
      merge: (persistedState, currentState) => {
        const persisted = persistedState && typeof persistedState === 'object'
          ? persistedState as Record<string, unknown>
          : {};
        const persistedWithoutDraft = { ...persisted };
        delete persistedWithoutDraft.adjudicationDraftV1;
        delete persistedWithoutDraft.adjudicationEvents;
        delete persistedWithoutDraft.lastGenerationId;
        delete persistedWithoutDraft.lastGenerationRepairContext;
        delete persistedWithoutDraft.repairAppliedGenerationId;
        delete persistedWithoutDraft.userProviderConfig;
        const merged = {
          ...currentState,
          ...persistedWithoutDraft,
          adjudicationEvents: restoreArenaAdjudicationDraft(persisted),
          reportFormat: persisted.reportFormat === 'web' ? 'web' : 'markdown',
          webPackageRef: persisted.reportFormat === 'web' ? WebPackageRefSchema.safeParse(persisted.webPackageRef).data ?? null : null,
          resultWebPackage: null,
          resultReportFormat: 'markdown',
          // 草稿 hydration 不导入结果 metadata，也不丢弃进程内已有结果的上下文。
          resultContext: currentState.resultContext,
          resultWebReady: false,
        } as BattleStoreState;
        if (persisted.settings && typeof persisted.settings === 'object') {
          merged.settings = { ...currentState.settings, ...(persisted.settings as Partial<BattleSettings>) };
        }
        return merged;
      },
      partialize: (state) => ({
        battleMode: state.battleMode,
        generationMode: state.generationMode,
        reportFormat: state.reportFormat,
        webPackageRef: state.webPackageRef,
        arenaFreeRankingEnabled: state.arenaFreeRankingEnabled,
        storyLength: state.storyLength,
        customStoryLength: state.customStoryLength,
        selectedLanguage: state.selectedLanguage,
        settings: state.settings,
        adjudicationDraftV1: createArenaAdjudicationDraft(state.adjudicationEvents),
      }),
      version: ARENA_ADJUDICATION_DRAFT_VERSION,
      migrate: (persistedState) => persistedState,
    }
  )
);

export const selectBattleSettings = (state: BattleStoreState) => state.settings;
