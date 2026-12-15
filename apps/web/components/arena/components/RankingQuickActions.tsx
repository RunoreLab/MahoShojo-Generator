'use client';

import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';

import { AI_PROVIDER_CATALOG } from '@/lib/ai/constants';
import { isStrictRankedModelBlacklisted } from '@/lib/arena/ranked-model-policy';
import {
  buildStrictSetupConfiguration,
  formatStrictReason,
  buildStrictSetupMissingReasons,
  normalizeStrictStoryGuidance,
  projectStrictSetupQuestionnaires,
  type LoadedStrictQuestionnairePreset,
} from '@mahoshojo/domain/arena-strict-setup';
import { formatBattleModeLabel } from '@mahoshojo/domain/public-ranking';
import { StrictSetupChecklist } from '@mahoshojo/ui-web/arena';
import { authStorage } from '@/lib/auth';
import { normalizeQuestionnaireDefinition, type QuestionnairePresetEntry } from '@/lib/questionnaires';
import { randomUUID } from '@/lib/crypto';
import { deriveSeasonStrictRules, formatSeasonTitle, getCurrentSeason, type SeasonsConfig } from '@/lib/seasons';
import { getScenarioPresetByFilename } from '@/lib/scenario-presets';
import { useAuth } from '@/lib/useAuth';

import { useBattleActions } from '../hooks/useBattleActions';
import { getArenaRosterCombatantKey, useBattleStore } from '../stores/useBattleStore';
import type { BattleStoreState, CombatantData } from '../types';

type StrictRangeInfo = {
  absDiff: number;
  maxAbsDiff: number;
  exceededBy: number;
  aRating: number;
  bRating: number;
  aGames?: number;
  bGames?: number;
  lowGamesTightened?: boolean;
};

type StrictPairInfo = {
  used: number | null;
  limit: number;
  exceeded: boolean | null;
  recentDeduped: boolean | null;
  recentAppliedAtIso: string | null;
  nextEligibleAtIso: string | null;
  windowMinutes: number;
};

type StrictPreflightResponse =
  | {
      success: true;
      willCount: boolean;
      reasons: string[];
      daily: {
        used: number | null;
        limit: number;
        exceeded: boolean | null;
        sinceIso: string | null;
      };
      pair: StrictPairInfo;
      range?: StrictRangeInfo | null;
    }
  | { success: false; error: string };

const fetchJson = async <T,>(url: string): Promise<T> => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
};

const requireLore = (questionnaire: { title?: string; loreMarkdown?: string | null | undefined }) => {
  const lore = typeof questionnaire.loreMarkdown === 'string' ? questionnaire.loreMarkdown.trim() : '';
  if (!lore) {
    const title = typeof questionnaire.title === 'string' ? questionnaire.title.trim() : '';
    throw new Error(title ? `「${title}」不包含 loreMarkdown，无法用于设定注入` : '该问卷不包含 loreMarkdown，无法用于设定注入');
  }
};

const pickNonBlacklistedModelForProvider = (providerId: string): string | null => {
  if (providerId === 'system') return 'default';

  const provider = AI_PROVIDER_CATALOG.find((item) => item.id === providerId) ?? null;
  if (!provider) return null;

  const preferred: string[] = [
    'gemini-2.5-flash-lite',
    'gemini-3.1-flash-lite-preview',
    'gemini-2.5-flash',
    'gemini-2.0-flash-lite',
    'gemini-2.0-flash',
    'gemini-3-flash-preview',
    'gemini-3.1-pro-preview',
    'gemini-3-pro-preview',
    'google/gemini-2.5-flash-lite',
    'google/gemini-3.1-flash-lite-preview',
    'google/gemini-2.5-flash',
    'google/gemini-2.0-flash-lite',
    'google/gemini-2.0-flash',
    'google/gemini-3-flash-preview',
    'google/gemini-3.1-pro-preview',
    'google/gemini-3-pro-preview',
  ];

  for (const value of preferred) {
    const exists = provider.models.some((model) => model.value === value);
    if (!exists) continue;
    if (isStrictRankedModelBlacklisted(value)) continue;
    return value;
  }

  const firstNonBlacklisted = provider.models.find((model) => !isStrictRankedModelBlacklisted(model.value));
  return firstNonBlacklisted?.value ?? null;
};


const formatStrictTimeHint = (iso: string | null): string | null => {
  if (typeof iso !== 'string' || !iso.trim()) return null;
  const value = new Date(iso);
  if (!Number.isFinite(value.getTime())) return null;
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(value);
};

const formatStrictReasonWithDetails = (
  code: string,
  range: StrictRangeInfo | null,
  pair: StrictPairInfo | null,
): string => {
  if (code === 'random-disabled') return '请开启严格排位随机匹配';
  if (code === 'random-owner') return '请只选择一张自己的公开、已审核角色卡';
  if (code === 'strict-out-of-range') {
    if (!range || typeof range !== 'object') return formatStrictReason(code);

    const absDiff = Number.isFinite(range.absDiff) ? Math.max(0, Math.floor(range.absDiff)) : null;
    const maxAbsDiff = Number.isFinite(range.maxAbsDiff) ? Math.max(0, Math.floor(range.maxAbsDiff)) : null;
    if (absDiff == null || maxAbsDiff == null) return formatStrictReason(code);

    const exceededBy = Math.max(0, absDiff - maxAbsDiff);
    const aRating = Number.isFinite(range.aRating) ? Math.floor(range.aRating) : null;
    const bRating = Number.isFinite(range.bRating) ? Math.floor(range.bRating) : null;
    const ratings = aRating != null && bRating != null ? `；双方分 ${aRating} vs ${bRating}` : '';
    const tightened = range.lowGamesTightened ? '；因低局数保护已额外收紧分差门槛' : '';
    return `对手分差过大：允许 ≤${maxAbsDiff}，当前差 ${absDiff}（超出 ${exceededBy}${ratings}${tightened}）`;
  }

  if (code === 'dedup-user-pair') {
    const nextEligibleText = formatStrictTimeHint(pair?.nextEligibleAtIso ?? null);
    if (!pair || pair.windowMinutes <= 0) return formatStrictReason(code);
    return nextEligibleText
      ? `同一对手组合在 ${pair.windowMinutes} 分钟冷却期内重复对局，预计北京时间 ${nextEligibleText} 后恢复计分`
      : `同一对手组合在 ${pair.windowMinutes} 分钟冷却期内重复对局（严格去重）`;
  }

  if (code === 'pair-daily-limit') {
    if (pair?.used != null && Number.isFinite(pair.limit)) {
      return `同一对手组合今日已计 ${pair.used}/${pair.limit} 局，今日不再计入严格排位`;
    }
    return formatStrictReason(code);
  }

  return formatStrictReason(code);
};

export function RankingQuickActions() {
  const { isAuthenticated } = useAuth();
  const useBattleSelector = <T,>(selector: (state: BattleStoreState) => T) => useBattleStore(selector);
  const { handleScenarioPaste } = useBattleActions();

  const battleMode = useBattleSelector((state) => state.battleMode);
  const setBattleMode = useBattleSelector((state) => state.setBattleMode);
  const selectedLanguage = useBattleSelector((state) => state.selectedLanguage);
  const setSelectedLanguage = useBattleSelector((state) => state.setSelectedLanguage);
  const arenaFreeRankingEnabled = useBattleSelector((state) => state.arenaFreeRankingEnabled);
  const setArenaFreeRankingEnabled = useBattleSelector((state) => state.setArenaFreeRankingEnabled);
  const strictRandomMatchEnabled = useBattleSelector((state) => state.strictRandomMatchEnabled);
  const setStrictRandomMatchEnabled = useBattleSelector((state) => state.setStrictRandomMatchEnabled);
  const storyLength = useBattleSelector((state) => state.storyLength);
  const settings = useBattleSelector((state) => state.settings);
  const updateSettings = useBattleSelector((state) => state.updateSettings);
  const adjudicationEvents = useBattleSelector((state) => state.adjudicationEvents);
  const setAdjudicationEvents = useBattleSelector((state) => state.setAdjudicationEvents);
  const combatants = useBattleSelector((state) => state.combatants);
  const userProviderConfig = useBattleSelector((state) => state.userProviderConfig);
  const setUserProviderConfig = useBattleSelector((state) => state.setUserProviderConfig);
  const scenario = useBattleSelector((state) => state.scenario);
  const auxScenarios = useBattleSelector((state) => state.auxScenarios);
  const materials = useBattleSelector((state) => state.materials);
  const selectedQuestionnaires = useBattleSelector((state) => state.selectedQuestionnaires);
  const setQuestionnaireSelections = useBattleSelector((state) => state.setQuestionnaireSelections);
  const updateCombatantCharacterGuidance = useBattleSelector((state) => state.updateCombatantCharacterGuidance);
  const clearScenario = useBattleSelector((state) => state.clearScenario);
  const clearAuxScenarios = useBattleSelector((state) => state.clearAuxScenarios);
  const clearMaterials = useBattleSelector((state) => state.clearMaterials);
  const isGenerating = useBattleSelector((state) => state.isGenerating);
  const setError = useBattleSelector((state) => state.setError);

  const seasonsQuery = useQuery({
    queryKey: ['seasonsConfig'],
    queryFn: () => fetchJson<SeasonsConfig>('/config/seasons.json'),
    staleTime: 60_000,
  });
  const currentSeason = useMemo(() => getCurrentSeason(seasonsQuery.data), [seasonsQuery.data]);
  const seasonStrictRules = useMemo(() => deriveSeasonStrictRules(currentSeason), [currentSeason]);

  const [strictPreflight, setStrictPreflight] = useState<StrictPreflightResponse | null>(null);
  const [isCheckingStrictPreflight, setIsCheckingStrictPreflight] = useState(false);

  const questionnaireLoreEnabled = useMemo(() => {
    return selectedQuestionnaires.some((selection) => {
      if (selection.useLore === false) return false;
      const lore = selection.questionnaire?.loreMarkdown;
      return typeof lore === 'string' && Boolean(lore.trim());
    });
  }, [selectedQuestionnaires]);

  const questionnaireLoreIds = useMemo(() => {
    const ids = selectedQuestionnaires
      .filter((selection) => selection.useLore !== false)
      .map((selection) => {
        const id = typeof selection.questionnaire?.id === 'string' ? selection.questionnaire.id.trim() : '';
        if (!id) return '';
        const lore = selection.questionnaire?.loreMarkdown;
        if (typeof lore !== 'string' || !lore.trim()) return '';
        return id;
      })
      .filter((value) => Boolean(value));
    return Array.from(new Set(ids)).slice(0, 20);
  }, [selectedQuestionnaires]);

  const readableCombatants = useMemo(
    () => combatants.filter((c): c is CombatantData => c && typeof c === 'object' && 'data' in c),
    [combatants],
  );

  const rankableCombatants = useMemo(
    () =>
      readableCombatants.filter((c) => {
        if (c.isPreset) return Boolean((c.filename ?? '').trim());
        return Boolean((c.sourceDataCardId ?? '').trim());
      }),
    [readableCombatants],
  );

  const strictSetupMissingReasons = useMemo(
    () =>
      buildStrictSetupMissingReasons({
        isAuthenticated,
        battleMode,
        requiredMode: seasonStrictRules.mode,
        requiredStoryGuidance: seasonStrictRules.storyGuidance,
        requiredScenarioPresetFilename: seasonStrictRules.scenarioPresetFilename,
        scenarioFileName: typeof scenario.fileName === 'string' ? scenario.fileName : null,
        scenarioIsPreset: scenario.isPreset === true,
        rankableCombatants,
        userGuidance: settings.userGuidance,
        selectedLanguage,
        readArenaHistory: settings.readArenaHistory,
        readCurrentState: settings.readCurrentState,
        readNarrativeHistory: settings.readNarrativeHistory,
        adjudicationEventCount: Array.isArray(adjudicationEvents) ? adjudicationEvents.length : 0,
        userProviderConfigModelId: userProviderConfig?.modelId ?? null,
        scenarioEnabled: battleMode === 'scenario' && Boolean(scenario.content),
        auxScenarioCount: auxScenarios.length,
        materialCount: materials.length,
        questionnaireLoreEnabled,
        questionnaireLoreAllowed: seasonStrictRules.questionnaireLoreAllowed,
        requiredQuestionnaireLorePresetIds: seasonStrictRules.questionnaireLorePresetIds,
        questionnaireLoreIds,
      }),
    [
      adjudicationEvents,
      auxScenarios.length,
      materials.length,
      battleMode,
      isAuthenticated,
      questionnaireLoreEnabled,
      questionnaireLoreIds,
      rankableCombatants,
      scenario.content,
      scenario.fileName,
      scenario.isPreset,
      selectedLanguage,
      seasonStrictRules.mode,
      seasonStrictRules.questionnaireLoreAllowed,
      seasonStrictRules.questionnaireLorePresetIds,
      seasonStrictRules.scenarioPresetFilename,
      seasonStrictRules.storyGuidance,
      settings.readArenaHistory,
      settings.readCurrentState,
      settings.readNarrativeHistory,
      settings.userGuidance,
      userProviderConfig?.modelId,
    ],
  );

  const handleApplyStrictSetup = async () => {
    if (isGenerating) return;

    const seasonLabel = currentSeason ? formatSeasonTitle(currentSeason) : null;
    const seasonPreset = seasonStrictRules.scenarioPresetFilename
      ? getScenarioPresetByFilename(seasonStrictRules.scenarioPresetFilename)
      : null;

    const shouldFixBlacklistedModel = Boolean(
      userProviderConfig && userProviderConfig.modelId !== 'default' && isStrictRankedModelBlacklisted(userProviderConfig.modelId),
    );
    let modelFixMessage: string | null = null;

    if (shouldFixBlacklistedModel) {
      const providerId = userProviderConfig?.providerId || 'system';
      const pickedModelId = pickNonBlacklistedModelForProvider(providerId);
      const nextProviderId = pickedModelId ? (providerId === 'system' ? 'system' : providerId) : 'system';
      const nextModelId = pickedModelId ?? 'default';
      const nextConfig = {
        providerId: nextProviderId,
        modelId: nextModelId,
        apiKey: nextProviderId === 'system' ? '' : (userProviderConfig?.apiKey ?? ''),
      };

      setUserProviderConfig(nextConfig);
      modelFixMessage =
        nextProviderId === 'system' && nextModelId === 'default'
          ? '已将 AI 模型恢复为「默认策略」'
          : `已将 AI 模型切换为「${nextModelId}」`;

      try {
        window.localStorage.setItem('arena.customProvider.selected', nextProviderId);
        window.localStorage.setItem(`arena.customProvider.model.${nextProviderId}`, nextModelId);
        window.dispatchEvent(
          new CustomEvent('mahoshojo:set-ai-provider-config', {
            detail: { providerId: nextProviderId, modelId: nextModelId },
          }),
        );
      } catch {
        // localStorage 在部分隐私模式/受限环境下可能不可用，忽略即可
      }
    }

    const configuration = buildStrictSetupConfiguration(seasonStrictRules, readableCombatants.map(getArenaRosterCombatantKey));
    setBattleMode(configuration.battleMode);
    setSelectedLanguage(configuration.selectedLanguage);
    updateSettings(configuration.settings);
    setAdjudicationEvents(configuration.adjudicationEvents);
    configuration.characterGuidanceUpdates.forEach(({ filename, characterGuidance }) => updateCombatantCharacterGuidance({ rosterKey: filename }, characterGuidance));
    if (configuration.clearScenario) clearScenario();
    if (configuration.clearAuxScenarios) clearAuxScenarios();
    if (configuration.clearMaterials) clearMaterials();

    let questionnaireAdjustmentMessage: string | null = null;
    try {
      const requiredPresetIds = seasonStrictRules.questionnaireLorePresetIds;
      const loadedPresets: LoadedStrictQuestionnairePreset[] = [];
      if (requiredPresetIds.length > 0) {
        const index = await fetchJson<{ presets?: QuestionnairePresetEntry[] }>('/questionnaires/presets/index.json');
        const presetEntries = Array.isArray(index?.presets) ? index.presets : [];
        for (const presetId of requiredPresetIds) {
          const id = presetId.trim();
          if (!id || loadedPresets.some((preset) => preset.presetId === id)) continue;
          const matchedEntry = presetEntries.find((entry) => entry.id === id);
          if (!matchedEntry) throw new Error(`未找到赛季指定的预设问卷：${id}`);
          const data = await fetchJson<unknown>(matchedEntry.path);
          const nativeAllowed = typeof (data as any)?.nativeAllowed === 'boolean' ? Boolean((data as any).nativeAllowed) : true;
          const normalized = normalizeQuestionnaireDefinition(data, {
            fallbackId: matchedEntry.id,
            fallbackKind: matchedEntry.kind,
            fallbackTitle: matchedEntry.title,
            nativeAllowed,
          });
          if (!normalized) throw new Error(`预设问卷解析失败：${id}`);
          if (normalized.id !== id) throw new Error(`预设问卷标识不匹配：${id}`);
          requireLore(normalized);
          loadedPresets.push({ presetId: id, questionnaire: normalized });
        }
      }

      const projection = projectStrictSetupQuestionnaires({
        rules: seasonStrictRules,
        selectedQuestionnaires,
        loadedPresets,
        createSelectionSuffix: () => {
          try {
            return randomUUID();
          } catch {
            // ignore
          }
          return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
        },
      });
      if (projection.changed) setQuestionnaireSelections(projection.selections);
      const { addedQuestionnaireLoreCount, disabledQuestionnaireLoreCount } = projection;
      if (requiredPresetIds.length > 0) {
        const parts: string[] = [];
        if (addedQuestionnaireLoreCount > 0) parts.push(`已自动添加赛季问卷设定卡 ${addedQuestionnaireLoreCount} 张`);
        if (disabledQuestionnaireLoreCount > 0) parts.push(`已关闭其它设定注入 ${disabledQuestionnaireLoreCount} 张`);
        questionnaireAdjustmentMessage = parts.length > 0 ? parts.join(' / ') : null;
      } else if (disabledQuestionnaireLoreCount > 0) {
        questionnaireAdjustmentMessage = `已关闭问卷/设定卡 Lore 注入 ${disabledQuestionnaireLoreCount} 张`;
      }
    } catch (error) {
      setError(`❌ 无法应用赛季问卷/设定卡规则：${error instanceof Error ? error.message : '未知错误'}`);
      return;
    }

    let seasonRuleMessage: string | null = null;
    if (seasonLabel) {
      const parts: string[] = [];
      parts.push(`赛季：${seasonLabel}`);
      if (seasonStrictRules.mode !== 'classic') parts.push(`模式：${formatBattleModeLabel(seasonStrictRules.mode)}`);
      if (seasonStrictRules.storyGuidance) parts.push('已应用赛季故事引导');
      if (seasonPreset) parts.push(`预设情景：${seasonPreset.title}`);
      if (seasonStrictRules.questionnaireLorePresetIds.length > 0) {
        parts.push(`强制问卷设定注入 ${seasonStrictRules.questionnaireLorePresetIds.length} 张`);
      } else if (!seasonStrictRules.questionnaireLoreAllowed) {
        parts.push('禁止问卷设定注入');
      }
      seasonRuleMessage = parts.length > 0 ? parts.join(' / ') : null;
    }

    if (seasonStrictRules.mode === 'scenario' && seasonStrictRules.scenarioPresetFilename) {
      try {
        const filename = seasonStrictRules.scenarioPresetFilename;
        const res = await fetch(`/scenario-presets/${encodeURIComponent(filename)}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = await res.text();
        await handleScenarioPaste(text, { fileName: filename, isPreset: true });
        setAdjudicationEvents([]);
      } catch (error) {
        setError(`❌ 无法应用赛季预设情景：${error instanceof Error ? error.message : '未知错误'}`);
        return;
      }
    } else if (seasonStrictRules.mode === 'scenario') {
      setError('✅ 已切换为情景模式（赛季规则）：请继续选择主情景后再开始排位。');
      return;
    }

    setError(
      `✅ 已应用严格排位设置：${formatBattleModeLabel(seasonStrictRules.mode)}模式 / 简体中文 / ${
        seasonStrictRules.storyGuidance ? '应用赛季故事引导' : '清空引导'
      } / 关闭读取 / 清空判定与行动引导${
        seasonRuleMessage ? ` / ${seasonRuleMessage}` : ''
      }${questionnaireAdjustmentMessage ? ` / ${questionnaireAdjustmentMessage}` : ''}${
        modelFixMessage ? ` / ${modelFixMessage}` : ''
      }`,
    );
  };

  const strictPreflightPayload = useMemo(() => {
    const minimalCombatants = combatants.map((c) => {
      if (!c || typeof c !== 'object') return null;
      if (!('data' in c)) return { placeholder: true };
      const dataCombatant = c as CombatantData;
      return {
        isPreset: Boolean(dataCombatant.isPreset),
        filename: typeof dataCombatant.filename === 'string' ? dataCombatant.filename : null,
        sourceDataCardId: typeof dataCombatant.sourceDataCardId === 'string' ? dataCombatant.sourceDataCardId : null,
        characterGuidance: typeof dataCombatant.characterGuidance === 'string' ? dataCombatant.characterGuidance : null,
      };
    });

    return {
      battleMode,
      language: selectedLanguage,
      storyLength,
      scenarioEnabled: battleMode === 'scenario' && Boolean(scenario.content),
      scenarioFileName: battleMode === 'scenario' ? scenario.fileName : null,
      auxScenarioCount: auxScenarios.length,
      materialCount: materials.length,
      questionnaireLoreEnabled,
      questionnaireLoreIds,
      settings: {
        userGuidance: settings.userGuidance,
        readArenaHistory: settings.readArenaHistory,
        readCurrentState: settings.readCurrentState,
        readNarrativeHistory: settings.readNarrativeHistory,
      },
      combatants: minimalCombatants,
      adjudicationEventCount: Array.isArray(adjudicationEvents) ? adjudicationEvents.length : 0,
      ...(userProviderConfig && userProviderConfig.modelId !== 'default'
        ? { customProvider: { providerId: userProviderConfig.providerId, modelId: userProviderConfig.modelId } }
        : {}),
    };
  }, [
    adjudicationEvents,
    auxScenarios.length,
    materials.length,
    battleMode,
    combatants,
    scenario.content,
    scenario.fileName,
    selectedLanguage,
    questionnaireLoreEnabled,
    questionnaireLoreIds,
    settings.readArenaHistory,
    settings.readCurrentState,
    settings.readNarrativeHistory,
    settings.userGuidance,
    storyLength,
    userProviderConfig,
  ]);

  const localStrictReasons = useMemo(() => {
    const reasons: string[] = [];
    if (!isAuthenticated) reasons.push('need-login');
    if (battleMode !== seasonStrictRules.mode) {
      reasons.push(seasonStrictRules.mode === 'classic' ? 'mode-not-classic' : 'mode-not-season');
    }
    if (!strictRandomMatchEnabled) reasons.push('random-disabled');
    if (combatants.length !== 1 || readableCombatants.length !== 1 || readableCombatants[0]?.isPreset) reasons.push('random-owner');
    if (selectedLanguage !== 'zh-CN') reasons.push('language-not-zh-cn');

    const actualStoryGuidance = normalizeStrictStoryGuidance(settings.userGuidance);
    if (seasonStrictRules.storyGuidance) {
      if (!actualStoryGuidance) reasons.push('season-user-guidance-missing');
      else if (actualStoryGuidance !== seasonStrictRules.storyGuidance) reasons.push('season-user-guidance-mismatch');
    } else if (actualStoryGuidance) {
      reasons.push('has-user-guidance');
    }

    if (seasonStrictRules.questionnaireLorePresetIds.length > 0) {
      const requiredSet = new Set(seasonStrictRules.questionnaireLorePresetIds);
      const actualSet = new Set(questionnaireLoreIds);
      let ok = requiredSet.size === actualSet.size;
      if (ok) {
        for (const id of requiredSet) {
          if (!actualSet.has(id)) {
            ok = false;
            break;
          }
        }
      }
      if (!ok) reasons.push('season-questionnaire-lore-mismatch');
    } else if (questionnaireLoreEnabled && !seasonStrictRules.questionnaireLoreAllowed) {
      reasons.push('season-questionnaire-lore-not-allowed');
    }

    if (settings.readArenaHistory) reasons.push('read-arena-history');
    if (settings.readCurrentState) reasons.push('read-current-state');
    if (settings.readNarrativeHistory) reasons.push('read-narrative-history');
    if (Array.isArray(adjudicationEvents) && adjudicationEvents.length > 0) reasons.push('has-adjudication-events');
    if (materials.length > 0) reasons.push('has-materials');
    if (readableCombatants.some((c) => (c.characterGuidance ?? '').trim())) reasons.push('has-character-guidance');
    if (userProviderConfig?.modelId && userProviderConfig.modelId !== 'default' && isStrictRankedModelBlacklisted(userProviderConfig.modelId)) {
      reasons.push('ai-model-blacklisted');
    }

    if (seasonStrictRules.mode === 'scenario') {
      if (!scenario.content) reasons.push('season-scenario-missing');
      if (seasonStrictRules.scenarioPresetFilename) {
        const fileName = typeof scenario.fileName === 'string' ? scenario.fileName.trim() : '';
        if (scenario.isPreset !== true || fileName !== seasonStrictRules.scenarioPresetFilename) {
          reasons.push('season-scenario-preset-mismatch');
        }
      }
      if (auxScenarios.length > 0) reasons.push('season-aux-scenarios-not-allowed');
    }

    if (combatants.length === 1) {
      const invalid = readableCombatants.some((c) => {
        if (c.isPreset) return !(typeof c.filename === 'string' && c.filename.trim());
        return !(typeof c.sourceDataCardId === 'string' && c.sourceDataCardId.trim());
      });
      if (invalid) reasons.push('combatants-unrankable');
    }

    return reasons;
  }, [
    adjudicationEvents,
    auxScenarios.length,
    materials.length,
    battleMode,
    strictRandomMatchEnabled,
    combatants.length,
    isAuthenticated,
    readableCombatants,
    scenario.content,
    scenario.fileName,
    scenario.isPreset,
    selectedLanguage,
    questionnaireLoreEnabled,
    questionnaireLoreIds,
    seasonStrictRules.mode,
    seasonStrictRules.questionnaireLoreAllowed,
    seasonStrictRules.questionnaireLorePresetIds,
    seasonStrictRules.scenarioPresetFilename,
    seasonStrictRules.storyGuidance,
    settings.readArenaHistory,
    settings.readCurrentState,
    settings.readNarrativeHistory,
    settings.userGuidance,
    userProviderConfig?.modelId,
  ]);

  useEffect(() => {
    if (!isAuthenticated) {
      setStrictPreflight(null);
      setIsCheckingStrictPreflight(false);
      return;
    }
    if (isGenerating || localStrictReasons.length > 0) {
      setStrictPreflight(null);
      setIsCheckingStrictPreflight(false);
      return;
    }

    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      (async () => {
        try {
          setIsCheckingStrictPreflight(true);
          const authHeader = await authStorage.getAuthHeader();
          const headers: Record<string, string> = { 'Content-Type': 'application/json' };
          if (authHeader) headers.Authorization = authHeader;

          const res = await fetch('/api/arena/strict-preflight', {
            method: 'POST',
            headers,
            body: JSON.stringify(strictPreflightPayload),
            signal: controller.signal,
          });
          const json = (await res.json()) as StrictPreflightResponse;
          if (!res.ok) {
            const err = (json as any)?.error || `HTTP ${res.status}`;
            throw new Error(err);
          }
          setStrictPreflight(json);
        } catch (error) {
          if (controller.signal.aborted) return;
          setStrictPreflight({ success: false, error: error instanceof Error ? error.message : '无法检查严格排位计分状态' });
        } finally {
          if (!controller.signal.aborted) setIsCheckingStrictPreflight(false);
        }
      })();
    }, 350);

    return () => {
      controller.abort();
      window.clearTimeout(timeout);
    };
  }, [isAuthenticated, localStrictReasons.length, strictPreflightPayload, isGenerating]);

  const strictIndicator = useMemo(() => {
    if (strictPreflight?.success === true) {
      return {
        willCount: strictPreflight.willCount,
        reasons: strictPreflight.reasons,
        range: strictPreflight.range ?? null,
        pair: strictPreflight.pair ?? null,
        daily: strictPreflight.daily,
        source: 'server' as const,
      };
    }
    return {
      willCount: localStrictReasons.length === 0,
      reasons: localStrictReasons,
      range: null,
      pair: null,
      daily: null,
      source: 'local' as const,
    };
  }, [localStrictReasons, strictPreflight]);

  const freeRankingToggleId = 'arena-free-ranking-enabled';
  const strictCountReady = strictIndicator.willCount;

  return (
    <section className="mt-4 overflow-hidden rounded-xl border border-gray-200 bg-white/70 shadow-sm ring-1 ring-black/5">
      <div className="flex flex-col gap-4 p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-gray-900">排位赛</h3>
              <span
                className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                  strictCountReady ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'
                }`}
              >
                {strictCountReady ? '可计分' : '不计分'}
              </span>
              {strictIndicator.source === 'server' ? (
                <span className="inline-flex items-center rounded-full bg-gray-100 px-2 py-0.5 text-[11px] font-medium text-gray-700">
                  服务器预检
                </span>
              ) : (
                <span className="inline-flex items-center rounded-full bg-gray-100 px-2 py-0.5 text-[11px] font-medium text-gray-700">
                  本地预检
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-col items-stretch gap-2 sm:items-end">
            <button
              type="button"
              onClick={handleApplyStrictSetup}
              disabled={isGenerating}
              className="inline-flex items-center justify-center gap-2 rounded-full bg-amber-500 px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-amber-600 focus:outline-none focus:ring-2 focus:ring-amber-500/30 disabled:cursor-not-allowed disabled:opacity-60"
              title="将严格排位相关设置一键安排到位"
            >
              一键严格设置
            </button>
          </div>
        </div>

        <label
          htmlFor={freeRankingToggleId}
          className={`flex items-start justify-between gap-3 rounded-xl border border-gray-200 bg-white/60 p-3 ${
            isGenerating ? 'cursor-not-allowed opacity-70' : 'cursor-pointer'
          }`}
        >
          <div className="min-w-0">
            <div className="text-sm font-medium text-gray-900">自由排位计分</div>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-medium text-gray-600">{arenaFreeRankingEnabled ? '已开启' : '已关闭'}</span>
            <span className="relative inline-flex h-6 w-11 flex-none items-center">
              <input
                id={freeRankingToggleId}
                type="checkbox"
                role="switch"
                checked={arenaFreeRankingEnabled}
                onChange={(e) => setArenaFreeRankingEnabled(e.target.checked)}
                disabled={isGenerating}
                className="peer sr-only"
                aria-label="启用自由排位计分"
              />
              <span className="h-6 w-11 rounded-full bg-gray-300 transition-colors peer-checked:bg-pink-500 peer-disabled:opacity-60" />
              <span className="absolute left-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform peer-checked:translate-x-5 peer-disabled:opacity-60" />
            </span>
          </div>
        </label>

        <label className={`flex items-start justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50/60 p-3 ${isGenerating ? 'cursor-not-allowed opacity-70' : 'cursor-pointer'}`}>
          <div className="min-w-0"><div className="text-sm font-medium text-gray-900">严格排位随机匹配</div>
            <p className="mt-1 text-xs text-gray-600">只选一张自己的公开角色卡。点击生成后随机匹配并决定顺序，锁定即扣 1 次，生成失败不自动返还。</p></div>
          <input type="checkbox" role="switch" checked={strictRandomMatchEnabled} disabled={isGenerating}
            onChange={(event) => setStrictRandomMatchEnabled(event.target.checked)} aria-label="启用严格排位随机匹配" />
        </label>

        <div className="grid gap-3 sm:grid-cols-2">
          <StrictSetupChecklist reasons={strictSetupMissingReasons} />

          <div className="rounded-xl border border-gray-200 bg-white/60 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="text-xs font-semibold text-gray-900">严格排位计分</div>
                {isCheckingStrictPreflight ? (
                  <span className="inline-flex items-center gap-1 text-[11px] text-gray-500">
                    <span className="h-3 w-3 animate-spin rounded-full border-2 border-gray-300 border-t-gray-500" />
                    检查中
                  </span>
                ) : null}
              </div>

              <div className="flex items-center gap-2">
                {strictIndicator.source === 'server' && strictIndicator.daily?.used != null ? (
                  <span
                    className="inline-flex items-center rounded-full bg-gray-100 px-2 py-0.5 text-[11px] font-medium text-gray-700"
                    title={
                      strictIndicator.daily.sinceIso
                        ? `按 UTC 统计：每日 UTC 00:00 刷新（北京时间 08:00）；统计起点：${strictIndicator.daily.sinceIso}`
                        : '按 UTC 统计：每日 UTC 00:00 刷新（北京时间 08:00）'
                    }
                  >
                    今日已用 {strictIndicator.daily.used}/{strictIndicator.daily.limit}
                  </span>
                ) : null}
                {strictIndicator.source === 'server' && strictIndicator.pair?.used != null ? (
                  <span
                    className="inline-flex items-center rounded-full bg-gray-100 px-2 py-0.5 text-[11px] font-medium text-gray-700"
                    title={
                      strictIndicator.pair.recentDeduped && strictIndicator.pair.nextEligibleAtIso
                        ? `该对手组合处于 ${strictIndicator.pair.windowMinutes} 分钟冷却期，预计北京时间 ${formatStrictTimeHint(strictIndicator.pair.nextEligibleAtIso) ?? strictIndicator.pair.nextEligibleAtIso} 后恢复计分`
                        : `同一对手组合今日已计 ${strictIndicator.pair.used}/${strictIndicator.pair.limit} 局`
                    }
                  >
                    同组合 {strictIndicator.pair.used}/{strictIndicator.pair.limit}
                  </span>
                ) : null}
                <span
                  className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                    strictCountReady ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'
                  }`}
                >
                  {strictCountReady ? '可申请匹配' : '未就绪'}
                </span>
              </div>
            </div>

            {strictCountReady ? (
              <div className="mt-2 text-xs text-gray-600">
                备注：最终仍可能因战报未给出/无法识别胜者、或结算异常而跳过计分。
              </div>
            ) : (
              <>
                <div className="mt-2 text-xs text-gray-600">
                  {strictIndicator.reasons.length > 0
                    ? `原因（${strictIndicator.reasons.length} 项）：${formatStrictReasonWithDetails(strictIndicator.reasons[0], strictIndicator.range, strictIndicator.pair)}`
                    : '原因：未知（建议刷新页面或稍后重试）'}
                </div>
                {strictIndicator.reasons.length > 1 ? (
                  <details className="group mt-2">
                    <summary className="flex cursor-pointer items-center justify-between gap-2 text-xs font-medium text-gray-700 hover:text-gray-900 [&::-webkit-details-marker]:hidden">
                      <span>查看全部原因</span>
                      <span className="text-gray-400 transition-transform group-open:rotate-180">▾</span>
                    </summary>
                    <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-gray-700">
                      {strictIndicator.reasons.map((reason) => (
                        <li key={reason}>{formatStrictReasonWithDetails(reason, strictIndicator.range, strictIndicator.pair)}</li>
                      ))}
                    </ul>
                  </details>
                ) : null}
              </>
            )}

            {strictPreflight?.success === false ? (
              <div className="mt-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                严格排位状态检查失败：{strictPreflight.error}
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}
