import { DesktopStrictPreflightRequestSchema, STRICT_PREFLIGHT_MAX_BYTES, STRICT_PREFLIGHT_VERSION } from '@mahoshojo/contracts/arena-strict-preflight';
import { getRequestUrl } from '@/lib/request-url';
import type { NextRequest } from 'next/server';

import { createRequestAuthUserResolver } from '@/lib/auth/request-auth-user';
import { isStrictRankedModelBlacklisted } from '@/lib/arena/ranked-model-policy';
import {
  buildPairKey,
  getStrictDailyUsage,
  getStrictPairUsage,
  getStrictRangeCheckResult,
  INITIAL_RATING,
  STRICT_DEDUP_WINDOW_MS,
  STRICT_DAILY_LIMIT,
  STRICT_SAME_PAIR_DAILY_LIMIT,
  type StrictRangeCheckResult,
} from '@/lib/database/arena-ratings';
import { getDrizzleDbFromRuntime, type AppDrizzleDb } from '@/lib/db/drizzle';
import { getDataCardMetaCardsByIds } from '@/lib/db/repositories/data-card-meta';
import { getStrictArenaRatingsByEntities } from '@/lib/db/repositories/arena-strict-preflight';
import { fetchCurrentSeasonFromOrigin } from '@/lib/seasons-config';
import { deriveSeasonStrictRules } from '@/lib/seasons';

type ApiSuccessResponse = {
  success: true;
  willCount: boolean;
  reasons: string[];
  range: StrictRangeCheckResult | null;
  daily: {
    used: number | null;
    limit: number;
    exceeded: boolean | null;
    sinceIso: string | null;
  };
  pair: {
    used: number | null;
    limit: number;
    exceeded: boolean | null;
    recentDeduped: boolean | null;
    recentAppliedAtIso: string | null;
    nextEligibleAtIso: string | null;
    windowMinutes: number;
  };
};

type ApiErrorResponse = { success: false; error: string };

const readString = (value: unknown): string => (typeof value === 'string' ? value : '');
const trimString = (value: unknown): string => readString(value).trim();
const readBoolean = (value: unknown): boolean => value === true || value === 'true' || value === 1 || value === '1';
const readNonNegativeInt = (value: unknown): number => {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.floor(n));
};

const normalizeStrictStoryGuidance = (value: unknown): string => {
  const trimmed = trimString(value);
  if (!trimmed) return '';
  return trimmed.slice(0, 200);
};

type ArenaEntity = { entityType: 'data_card' | 'preset'; entityId: string };

const isRankableCombatant = (value: unknown): boolean => {
  if (!value || typeof value !== 'object') return false;
  const anyValue = value as any;
  if (anyValue.isPreset) {
    return typeof anyValue.filename === 'string' && anyValue.filename.trim().length > 0;
  }
  return typeof anyValue.sourceDataCardId === 'string' && anyValue.sourceDataCardId.trim().length > 0;
};

const parseArenaEntityFromCombatant = (value: unknown): ArenaEntity | null => {
  if (!value || typeof value !== 'object') return null;
  const anyValue = value as any;
  if (anyValue.isPreset) {
    const filename = typeof anyValue.filename === 'string' ? anyValue.filename.trim() : '';
    if (!filename) return null;
    return { entityType: 'preset', entityId: filename };
  }
  const dataCardId = typeof anyValue.sourceDataCardId === 'string' ? anyValue.sourceDataCardId.trim() : '';
  if (!dataCardId) return null;
  return { entityType: 'data_card', entityId: dataCardId };
};

const validateStrictPublicDataCards = async (db: AppDrizzleDb, entities: ArenaEntity[], ownerUserId: number | null): Promise<
  { ok: true } | { ok: false; reason: 'strict-not-public' | 'strict-not-approved' | 'strict-not-character' | 'strict-card-missing' | 'strict-no-owned-combatant' }
> => {
  const ids = entities.filter((e) => e.entityType === 'data_card').map((e) => e.entityId).filter(Boolean);
  if (ids.length <= 0) return { ok: false, reason: 'strict-no-owned-combatant' };
  try {
    const rows = await getDataCardMetaCardsByIds(db, ids);
    const byId = new Map<string, (typeof rows)[number]>();
    rows.forEach((row) => {
      const id = typeof row?.id === 'string' ? row.id.trim() : '';
      if (!id) return;
      byId.set(id, row);
    });

    for (const id of ids) {
      const row = byId.get(id);
      if (!row) return { ok: false, reason: 'strict-card-missing' };
      if (row.type !== 'character') return { ok: false, reason: 'strict-not-character' };
      if (!row.isPublic) return { ok: false, reason: 'strict-not-public' };
      if (row.reviewStatus !== 'approved') return { ok: false, reason: 'strict-not-approved' };
    }

    if (ownerUserId == null || !ids.some((id) => byId.get(id)?.userId === ownerUserId)) {
      return { ok: false, reason: 'strict-no-owned-combatant' };
    }

    return { ok: true };
  } catch (error) {
    console.warn('strict-preflight 校验数据卡可用性失败（降级为不计 strict）:', error);
    return { ok: false, reason: 'strict-card-missing' };
  }
};

async function handler(req: NextRequest) {
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ success: false, error: 'Method Not Allowed' } satisfies ApiErrorResponse), {
      status: 405,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const incoming = (await req.json()) as any;
    // Legacy Web remains unchanged. Guarded Desktop callers require both an
    // asserted owner and an explicit server receipt, so old deployments fail closed.
    const guarded = incoming && typeof incoming === 'object' && Object.prototype.hasOwnProperty.call(incoming, 'expectedUserId');
    let body = incoming;
    let expectedUserId: number | null = null;
    if (guarded) {
      const { expectedUserId: expected, ...input } = incoming;
      const parsed = DesktopStrictPreflightRequestSchema.safeParse({ expectedUserId: expected, body: input });
      if (!parsed.success) return new Response(JSON.stringify({ success: false, error: '严格排位预检参数无效' } satisfies ApiErrorResponse), {
        status: 400, headers: { 'Content-Type': 'application/json' },
      });
      const wire = { ...parsed.data.body, expectedUserId: parsed.data.expectedUserId };
      if (new TextEncoder().encode(JSON.stringify(wire)).byteLength > STRICT_PREFLIGHT_MAX_BYTES) return new Response(JSON.stringify({ success: false, error: '严格排位预检输入超过传输上限' } satisfies ApiErrorResponse), {
        status: 413, headers: { 'Content-Type': 'application/json' },
      });
      expectedUserId = parsed.data.expectedUserId; body = parsed.data.body;
    }
    const user = await createRequestAuthUserResolver(req).getUser();
    if (guarded && (!user?.id || user.id !== expectedUserId)) return new Response(JSON.stringify({ success: false,
      error: user?.id ? '预检账号已变化，请重新确认' : '请先登录后再检查严格排位' } satisfies ApiErrorResponse), {
      status: user?.id ? 409 : 401, headers: { 'Content-Type': 'application/json' },
    });
    const db = getDrizzleDbFromRuntime();

    const battleMode = trimString(body?.battleMode ?? body?.mode);
    const language = trimString(body?.language);
    const scenarioEnabled = readBoolean(body?.scenarioEnabled);
    const scenarioFileName = trimString(body?.scenarioFileName);
    const auxScenarioCount = readNonNegativeInt(body?.auxScenarioCount);
    const materialCount = readNonNegativeInt(body?.materialCount);
    const questionnaireLoreEnabled = readBoolean(body?.questionnaireLoreEnabled);
    const questionnaireLoreIds = Array.isArray(body?.questionnaireLoreIds)
      ? (body.questionnaireLoreIds as unknown[])
          .map((value) => (typeof value === 'string' ? value.trim() : ''))
          .filter((value) => Boolean(value))
          .slice(0, 20)
      : [];

    const origin = getRequestUrl(req).origin;
    const currentSeason = await fetchCurrentSeasonFromOrigin(origin);
    const seasonStrictRules = deriveSeasonStrictRules(currentSeason);

    const settings = body?.settings && typeof body.settings === 'object' ? body.settings : {};
    const userGuidance = readString(settings?.userGuidance);
    const readArenaHistory = readBoolean(settings?.readArenaHistory);
    const readCurrentState = readBoolean(settings?.readCurrentState);
    const readNarrativeHistory = readBoolean(settings?.readNarrativeHistory);

    const combatants = Array.isArray(body?.combatants) ? body.combatants : null;
    const adjudicationEventCount = readNonNegativeInt(body?.adjudicationEventCount);

    const customProvider = body?.customProvider && typeof body.customProvider === 'object' ? body.customProvider : null;
    const customModelId = trimString(customProvider?.modelId);

    const reasons: string[] = [];
    let range: ApiSuccessResponse['range'] = null;
    let pairUsage: Awaited<ReturnType<typeof getStrictPairUsage>> = null;
    if (!user?.id) reasons.push('need-login');
    if (battleMode !== seasonStrictRules.mode) {
      reasons.push(seasonStrictRules.mode === 'classic' ? 'mode-not-classic' : 'mode-not-season');
    }
    const randomMatchPreflight = Array.isArray(combatants) && combatants.length === 1;
    if (!Array.isArray(combatants) || (combatants.length !== 2 && !randomMatchPreflight)) reasons.push('combatant-count-not-2');
    if (trimString(language) !== 'zh-CN') reasons.push('language-not-zh-cn');

    const actualStoryGuidance = normalizeStrictStoryGuidance(userGuidance);
    if (seasonStrictRules.storyGuidance) {
      if (!actualStoryGuidance) reasons.push('season-user-guidance-missing');
      else if (actualStoryGuidance !== seasonStrictRules.storyGuidance) reasons.push('season-user-guidance-mismatch');
    } else if (actualStoryGuidance) {
      reasons.push('has-user-guidance');
    }

    if (seasonStrictRules.mode === 'scenario') {
      if (!scenarioEnabled) reasons.push('season-scenario-missing');
      if (seasonStrictRules.scenarioPresetFilename) {
        if (scenarioFileName !== seasonStrictRules.scenarioPresetFilename) reasons.push('season-scenario-preset-mismatch');
      }
      if (auxScenarioCount > 0) reasons.push('season-aux-scenarios-not-allowed');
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

    if (readArenaHistory) reasons.push('read-arena-history');
    if (readCurrentState) reasons.push('read-current-state');
    if (readNarrativeHistory) reasons.push('read-narrative-history');
    if (adjudicationEventCount > 0) reasons.push('has-adjudication-events');
    if (materialCount > 0) reasons.push('has-materials');
    if (customModelId && isStrictRankedModelBlacklisted(customModelId)) reasons.push('ai-model-blacklisted');
    if (
      Array.isArray(combatants) &&
      combatants.some((c) => typeof c?.characterGuidance === 'string' && c.characterGuidance.trim())
    ) {
      reasons.push('has-character-guidance');
    }

    if (Array.isArray(combatants) && (combatants.length === 2 || randomMatchPreflight) && combatants.some((c) => !isRankableCombatant(c))) {
      reasons.push('combatants-unrankable');
    }

    if (reasons.length === 0 && Array.isArray(combatants) && randomMatchPreflight) {
      const player = parseArenaEntityFromCombatant(combatants[0]);
      if (!player) reasons.push('combatants-unrankable');
      else if (!db) reasons.push('strict-check-failed');
      else {
        const playerCheck = await validateStrictPublicDataCards(db, [player], user?.id ?? null);
        if (!playerCheck.ok) reasons.push(playerCheck.reason);
      }
    } else if (reasons.length === 0 && Array.isArray(combatants) && combatants.length === 2) {
      const entities = (combatants as unknown[]).map(parseArenaEntityFromCombatant);
      if (entities.some((e) => e == null)) {
        reasons.push('combatants-unrankable');
      } else if (!db) {
        reasons.push('strict-check-failed');
      } else {
        const [a, b] = entities as [ArenaEntity, ArenaEntity];
        const strictCardOk = await validateStrictPublicDataCards(db, [a, b], user?.id ?? null);
        if (!strictCardOk.ok) {
          reasons.push(strictCardOk.reason);
        } else {
          try {
            const ratingRows = await getStrictArenaRatingsByEntities(db, a, b);
            const aRow = ratingRows.find((r) => r.entityType === a.entityType && r.entityId === a.entityId);
            const bRow = ratingRows.find((r) => r.entityType === b.entityType && r.entityId === b.entityId);
            const aRating = typeof aRow?.rating === 'number' ? aRow.rating : INITIAL_RATING;
            const aGames = typeof aRow?.games === 'number' ? aRow.games : 0;
            const bRating = typeof bRow?.rating === 'number' ? bRow.rating : INITIAL_RATING;
            const bGames = typeof bRow?.games === 'number' ? bRow.games : 0;

            const involvesPreset = a.entityType === 'preset' || b.entityType === 'preset';
            if (!involvesPreset) {
              range = getStrictRangeCheckResult(
                { rating: aRating, games: aGames },
                { rating: bRating, games: bGames },
              );
              if (range && range.exceededBy > 0) {
                reasons.push('strict-out-of-range');
              }
            }

            if (typeof user?.id === 'number') {
              const pairKey = buildPairKey(a, b);
              pairUsage = await getStrictPairUsage(user.id, pairKey);
              if (pairUsage?.recentDeduped) {
                reasons.push('dedup-user-pair');
              } else if (pairUsage?.exceeded) {
                reasons.push('pair-daily-limit');
              }
            }
          } catch (error) {
            console.warn('strict-preflight 检查对手区间/去重失败（降级为不计 strict）:', error);
            reasons.push('strict-check-failed');
          }
        }
      }
    }

    const shouldConsiderDailyLimit = reasons.length === 0 && typeof user?.id === 'number';
    const dailyUsage = shouldConsiderDailyLimit ? await getStrictDailyUsage(user.id) : null;
    if (randomMatchPreflight && shouldConsiderDailyLimit && !dailyUsage) reasons.push('strict-check-failed');
    if ((dailyUsage?.exceeded ?? false) === true) {
      reasons.push('daily-limit');
    }

    // Desktop 0.2.0 and cached older Web clients prepare a self-selected pair.
    // Their reason formatter displays unknown strings verbatim, so return a
    // readable message in the existing v1 receipt rather than a new code that
    // those clients cannot translate. They must not be told this pair can score.
    if (Array.isArray(combatants) && combatants.length === 2) {
      reasons.push('严格排位已改为随机匹配，请更新桌面客户端或刷新网页后使用。');
    }

    const response: ApiSuccessResponse = {
      success: true,
      ...(guarded ? { preflightVersion: STRICT_PREFLIGHT_VERSION, viewerUserId: user!.id } : {}),
      willCount: reasons.length === 0,
      reasons,
      range,
      daily: {
        used: dailyUsage?.used ?? null,
        limit: STRICT_DAILY_LIMIT,
        exceeded: dailyUsage?.exceeded ?? null,
        sinceIso: dailyUsage?.sinceIso ?? null,
      },
      pair: {
        used: pairUsage?.usedToday ?? null,
        limit: pairUsage?.limit ?? STRICT_SAME_PAIR_DAILY_LIMIT,
        exceeded: pairUsage?.exceeded ?? null,
        recentDeduped: pairUsage?.recentDeduped ?? null,
        recentAppliedAtIso: pairUsage?.recentAppliedAtIso ?? null,
        nextEligibleAtIso: pairUsage?.nextEligibleAtIso ?? null,
        windowMinutes: Math.floor(STRICT_DEDUP_WINDOW_MS / 60000),
      },
    };

    return new Response(JSON.stringify(response), { status: 200, headers: { 'Content-Type': 'application/json' } });
  } catch (error) {
    console.error('strict-preflight 失败:', error);
    return new Response(JSON.stringify({ success: false, error: '无法检查严格排位计分状态' } satisfies ApiErrorResponse), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

export const appRouteHandler = handler;
export default appRouteHandler;
