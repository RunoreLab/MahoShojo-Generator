import { resolveAdjudicationEvents } from '@mahoshojo/domain/arena-adjudication';
import {
  ArenaGenerationFinalizationPendingError,
  type ArenaGenerationPersistenceWarning,
  generationCancelCode,
  isArenaGenerationAuditableRejection,
  isArenaPreparationSeed,
  isGenerationCancelReason,
} from '@mahoshojo/hosted-api/arena-generation/service';
import { readSafePublicAiError, createSafePublicAiError, getPublicAiErrorMessage } from '@mahoshojo/hosted-api/regular-generation';
import {
  ARENA_RESOURCE_BUDGET,
  countArenaReferenceItems,
  evaluateArenaPromptBudget,
  type ArenaHostedFundingMode,
} from '@mahoshojo/hosted-api/arena-generation/resource-budget';
import type {
  ArenaGenerationExecutor,
  ArenaGenerationExecutionInput,
  ArenaGenerationAuditableRejection,
  ArenaGenerationObserver,
  GenerationEventInput,
  GenerationTerminal,
  MaterializedArenaGeneration,
  PreflightedArenaGeneration,
  PreparedArenaGeneration,
  ArenaTrustedPvpContext,
} from '@mahoshojo/hosted-api/arena-generation/service';
import { createArenaStreamProjector } from './stream-projector';
import { assertStreamCompletion } from './completion';
import { WebPackageRefSchema, type WebPackageArtifact, type WebPackagePromptProjection } from '@mahoshojo/contracts/web-package';
import { ARENA_WEB_PACKAGE_META_ABSENT_MESSAGE, ArenaWebPackageQualificationError, qualifyArenaWebPackageOutput } from '@mahoshojo/ai-core/arena-generation';
import { createWebPackageOverlay, createWebPackageOverlayFromProjection, isWebPackageTargetError } from '@mahoshojo/web-package';
import { isWebArenaOutputContract } from './output-contract';

export const MAX_ARENA_COMBATANTS = ARENA_RESOURCE_BUDGET.maxCombatants;
const PREPARED_PAYLOAD_KEY = '__arenaGenerationRuntimeV1';
export const ARENA_GENERATION_MATERIALIZATION_VERSION = 'arena-runtime-v1';
const ARENA_RANDOM_DRAW_BUDGET = 4_096;

export type ArenaReasoningEvent =
  | { type: 'reasoning-start' }
  | { type: 'reasoning-delta'; text: string }
  | { type: 'reasoning-end' };

export type ArenaGenerationPrompt = {
  prompt: string;
  /**
   * Optional system-role instruction. The task prompt stays self-contained when
   * this is absent; when present the provider receives it as a real system
   * message so output discipline is not competing with creative guidance for
   * attention inside one user turn.
   */
  systemPrompt?: string;
  metadata: Record<string, unknown>;
};

export type ArenaGenerationUpstream = {
  body: ReadableStream<Uint8Array>;
  telemetry: Record<string, unknown>;
};

export type ArenaGenerationFinalizationInput = {
  generationId: string;
  generationRequestId: string;
  actorKey: string;
  payloadHash: string;
  payload: Record<string, unknown>;
  metadata: Record<string, unknown>;
  markdown: string;
  telemetry: Record<string, unknown>;
  status: 'completed' | 'failed' | 'cancelled' | 'producer_lost';
  errorCode: string | null;
  signal: AbortSignal;
};

export type ArenaGenerationFinalizationResult = {
  resultRef: string | null;
  ranking: unknown | null;
  persistenceWarning?: ArenaGenerationPersistenceWarning;
};

export interface ArenaGenerationRuntimeDependencies {
  finishStrictMatch?: ArenaGenerationExecutor['finishStrictMatch'];
  readActiveStrictMatch?: ArenaGenerationExecutor['readActiveStrictMatch'];
  readStrictMatchIdentity?: ArenaGenerationExecutor['readStrictMatchIdentity'];
  matchStrict?(_input: { generationId: string; generationRequestId: string; payloadHash: string; request: Request; actorKey: string; payload: Record<string, unknown> }): Promise<Response | null>;
  preparePayload?(_input: {
    request: Request;
    actorKey: string;
    generationRequestId: string;
    payload: Record<string, unknown>;
  }): Promise<Record<string, unknown> | ArenaGenerationAuditableRejection | Response>;
  checkSafety(_input: {
    request: Request;
    actorKey: string;
    payload: Record<string, unknown>;
  }): Promise<Response | null>;
  buildPrompt(_input: {
    actorKey: string;
    payload: Record<string, unknown>;
    random: () => number;
  }): Promise<ArenaGenerationPrompt>;
  generate(_input: {
    generationId: string;
    payload: Record<string, unknown>;
    prompt: string;
    systemPrompt?: string;
    signal: AbortSignal;
    onReasoning(_event: ArenaReasoningEvent): Promise<void>;
  }): Promise<ArenaGenerationUpstream>;
  finalize(
    _input: ArenaGenerationFinalizationInput,
  ): Promise<ArenaGenerationFinalizationResult>;
  observer?: ArenaGenerationObserver;
}

type PreparedRuntimePayload = {
  prompt: string;
  systemPrompt?: string;
  metadata: Record<string, unknown>;
};

const jsonResponse = (payload: unknown, status: number): Response => new Response(
  JSON.stringify(payload),
  {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'Content-Type': 'application/json; charset=utf-8',
    },
  },
);

type ArenaPayloadValidationFailure = {
  response: Response;
  code: string;
};

class ArenaOutputBudgetExceededError extends Error {
  constructor() {
    super('ARENA_OUTPUT_BUDGET_EXCEEDED');
    this.name = 'ArenaOutputBudgetExceededError';
  }
}

/**
 * Web 包输出契约失败。两个原因对用户是完全不同的下一步，因此分成两个公开
 * 错误码：缺少 Arena control trailer（协议没遵守，重试可能仍失败）与目标
 * 文件未通过格式/schema 校验（包期望的产物没拿到）。两者都不携带模型输出、
 * 校验细节或 provider 数据。
 */
const webPackageOutputError = (
  code: 'ARENA_WEB_PACKAGE_OUTPUT_INVALID' | 'ARENA_WEB_PACKAGE_TARGET_INVALID'
    | 'ARENA_WEB_PACKAGE_TARGET_MALFORMED' | 'ARENA_WEB_PACKAGE_TARGET_SCHEMA',
): Error => createSafePublicAiError({ code, message: getPublicAiErrorMessage(code)! });

/** Shape and schema failures need different copy: the first is a format problem, the second a contract problem. */
const webPackageTargetFailureCode = (error: unknown): 'ARENA_WEB_PACKAGE_TARGET_INVALID'
  | 'ARENA_WEB_PACKAGE_TARGET_MALFORMED' | 'ARENA_WEB_PACKAGE_TARGET_SCHEMA' => {
  if (isWebPackageTargetError(error)) {
    if (error.failure === 'json-shape') return 'ARENA_WEB_PACKAGE_TARGET_MALFORMED';
    if (error.failure === 'json-schema') return 'ARENA_WEB_PACKAGE_TARGET_SCHEMA';
  }
  return 'ARENA_WEB_PACKAGE_TARGET_INVALID';
};

const validationFailure = (
  code: string,
  error: string,
  status: number,
): ArenaPayloadValidationFailure => ({
  code,
  response: jsonResponse({ code, error }, status),
});

const validateInfrastructureBudget = (
  payload: Record<string, unknown>,
): ArenaPayloadValidationFailure | null => {
  const combatants = payload.combatants;
  if (Array.isArray(combatants) && combatants.length > MAX_ARENA_COMBATANTS) {
    return validationFailure(
      'ARENA_PARTICIPANTS_LIMIT',
      `角色最多 ${MAX_ARENA_COMBATANTS} 位`,
      413,
    );
  }
  if (
    Array.isArray(payload.adjudicationEvents)
    && payload.adjudicationEvents.length > ARENA_RESOURCE_BUDGET.maxAdjudicationEvents
  ) {
    return validationFailure(
      'ARENA_ADJUDICATION_EVENTS_LIMIT',
      `裁定事件最多 ${ARENA_RESOURCE_BUDGET.maxAdjudicationEvents} 个`,
      413,
    );
  }
  const referenceItems = countArenaReferenceItems(payload);
  if (referenceItems > ARENA_RESOURCE_BUDGET.maxReferenceItemsSanity) {
    return validationFailure(
      'ARENA_REFERENCE_ITEMS_LIMIT',
      `辅助情景、素材、问卷与叙事历史合计最多 ${ARENA_RESOURCE_BUDGET.maxReferenceItemsSanity} 项`,
      413,
    );
  }
  return null;
};

const validatePayload = (payload: Record<string, unknown>): ArenaPayloadValidationFailure | null => {
  const mode = typeof payload.mode === 'string' ? payload.mode : 'classic';
  const combatants = payload.combatants;
  const minimum = payload.strictRandomMatch === true || mode === 'daily' || mode === 'scenario' ? 1 : 2;
  if (!Array.isArray(combatants) || combatants.length < minimum) {
    return validationFailure(
      'ARENA_PARTICIPANTS_INVALID',
      `该模式至少需要 ${minimum} 位角色`,
      400,
    );
  }
  if (payload.pvpContext !== undefined) {
    const context = payload.pvpContext;
    if (!context || typeof context !== 'object' || Array.isArray(context)) {
      return validationFailure('ARENA_PVP_CONTEXT_INVALID', 'pvpContext 无效', 400);
    }
    const record = context as Record<string, unknown>;
    if (['roomId', 'matchId', 'roundId'].some((key) => (
      typeof record[key] !== 'string'
      || !(record[key] as string).trim()
      || (record[key] as string).trim().length > 128
    ))) {
      return validationFailure('ARENA_PVP_CONTEXT_INVALID', 'pvpContext 无效', 400);
    }
  }
  return null;
};

const resolveFundingMode = (payload: Record<string, unknown>): ArenaHostedFundingMode => {
  const context = payload.__arenaServerContextV1;
  if (!context || typeof context !== 'object' || Array.isArray(context)) return 'hosted-system';
  return (context as { fundingMode?: unknown }).fundingMode === 'hosted-byok'
    ? 'hosted-byok'
    : 'hosted-system';
};

const redactSemanticValue = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(redactSemanticValue);
  if (!value || typeof value !== 'object') return value;
  const output: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (
      key === PREPARED_PAYLOAD_KEY
      || key.startsWith('__arenaServer')
      || key === 'adjudicationResults'
      || key === 'apiKey'
      || key === 'signature'
    ) continue;
    output[key] = redactSemanticValue(entry);
  }
  return output;
};

export const redactArenaGenerationSemanticPayload = (
  payload: Record<string, unknown>,
): Record<string, unknown> => {
  const semantic = redactSemanticValue(payload) as Record<string, unknown>;
  if (semantic.reportFormat === 'markdown') delete semantic.reportFormat;
  const snapshot = semantic.multiplayerGenerationSnapshot;
  if (snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot)) {
    const config = (snapshot as Record<string, unknown>).sharedConfig;
    if (config && typeof config === 'object' && !Array.isArray(config)) {
      const sharedConfig = config as Record<string, unknown>;
      if (sharedConfig.reportFormat === 'markdown') delete sharedConfig.reportFormat;
    }
  }
  return semantic;
};

const readAuditablePvpContext = (
  payload: Record<string, unknown>,
): ArenaGenerationAuditableRejection['audit'] | null => {
  const serverContext = payload.__arenaServerContextV1;
  if (!serverContext || typeof serverContext !== 'object' || Array.isArray(serverContext)) return null;
  const record = serverContext as Record<string, unknown>;
  const pvpValue = record.trustedPvpContext;
  if (!pvpValue || typeof pvpValue !== 'object' || Array.isArray(pvpValue)) return null;
  const pvpRecord = pvpValue as Record<string, unknown>;
  const pvpContext = {
    roomId: typeof pvpRecord.roomId === 'string' ? pvpRecord.roomId : '',
    matchId: typeof pvpRecord.matchId === 'string' ? pvpRecord.matchId : '',
    roundId: typeof pvpRecord.roundId === 'string' ? pvpRecord.roundId : '',
  } satisfies ArenaTrustedPvpContext;
  if (Object.values(pvpContext).some((value) => !value || value.length > 128)) return null;
  const endpoint = typeof record.endpoint === 'string' ? record.endpoint : '';
  const deliveryMode = record.deliveryMode;
  const startedAt = typeof record.startedAt === 'string' ? record.startedAt : '';
  if (!endpoint || !startedAt || (deliveryMode !== 'stream' && deliveryMode !== 'non-stream')) {
    return null;
  }
  return {
    endpoint,
    generationMode: deliveryMode,
    startedAt,
    mode: typeof payload.mode === 'string' && payload.mode.trim() ? payload.mode.trim() : 'classic',
    pvpContext,
  };
};

const auditablePvpRejection = (input: {
  actorKey: string;
  generationRequestId: string;
  payload: Record<string, unknown>;
  response: Response;
  code: string;
  stage: string;
}): ArenaGenerationAuditableRejection | Response => {
  const audit = readAuditablePvpContext(input.payload);
  if (!audit || !input.actorKey || !input.generationRequestId) return input.response;
  return {
    kind: 'auditable-rejection',
    response: input.response,
    actorKey: input.actorKey,
    generationRequestId: input.generationRequestId,
    code: input.code,
    stage: input.stage,
    fingerprintPayload: redactArenaGenerationSemanticPayload(input.payload),
    audit,
  };
};

const createSeededRandom = async (preparationSeed: string): Promise<() => number> => {
  if (!isArenaPreparationSeed(preparationSeed)) {
    throw new Error('ARENA_GENERATION_PREPARATION_SEED_INVALID');
  }
  const keyBytes = Uint8Array.from(
    preparationSeed.match(/.{2}/gu) ?? [],
    (value) => Number.parseInt(value, 16),
  );
  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'AES-CTR' },
    false,
    ['encrypt'],
  );
  const randomBytes = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-CTR', counter: new Uint8Array(16), length: 64 },
    key,
    new Uint8Array(ARENA_RANDOM_DRAW_BUDGET * Uint32Array.BYTES_PER_ELEMENT),
  ));
  const view = new DataView(randomBytes.buffer, randomBytes.byteOffset, randomBytes.byteLength);
  let offset = 0;
  return (): number => {
    if (offset >= randomBytes.byteLength) {
      throw new Error('ARENA_GENERATION_RANDOM_BUDGET_EXHAUSTED');
    }
    const value = view.getUint32(offset, false) / 0x1_0000_0000;
    offset += Uint32Array.BYTES_PER_ELEMENT;
    return value;
  };
};


const readPrepared = (payload: Record<string, unknown>): PreparedRuntimePayload => {
  const value = payload[PREPARED_PAYLOAD_KEY];
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('ARENA_GENERATION_PAYLOAD_NOT_PREPARED');
  }
  const record = value as Record<string, unknown>;
  if (
    typeof record.prompt !== 'string'
    || !record.metadata
    || typeof record.metadata !== 'object'
    || Array.isArray(record.metadata)
  ) {
    throw new Error('ARENA_GENERATION_PAYLOAD_NOT_PREPARED');
  }
  return {
    prompt: record.prompt,
    // Absent for every contract that never had a system role, so this stays
    // backwards compatible with payloads prepared by older builds.
    ...(typeof record.systemPrompt === 'string' && record.systemPrompt
      ? { systemPrompt: record.systemPrompt }
      : {}),
    metadata: record.metadata as Record<string, unknown>,
  };
};

const readWithAbort = async (
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
) => {
  if (signal.aborted) throw new DOMException('aborted', 'AbortError');
  let removeListener = (): void => undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    const onAbort = (): void => {
      void reader.cancel(signal.reason).catch(() => undefined);
      reject(new DOMException('aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    removeListener = () => signal.removeEventListener('abort', onAbort);
  });
  try {
    return await Promise.race([reader.read(), aborted]);
  } finally {
    removeListener();
  }
};

const errorCodeOf = (error: unknown, signal: AbortSignal): string => {
  if (signal.reason === 'producer_lost') return 'PRODUCER_OWNERSHIP_LOST';
  if (signal.aborted) {
    return generationCancelCode(
      isGenerationCancelReason(signal.reason) ? signal.reason : 'user',
    );
  }
  if (error instanceof Error && error.name === 'AbortError') return 'GENERATION_ABORTED';
  if (error instanceof ArenaOutputBudgetExceededError) return 'ARENA_OUTPUT_BUDGET_EXCEEDED';
  return 'GENERATION_FAILED';
};

export const createArenaGenerationRuntime = (
  dependencies: ArenaGenerationRuntimeDependencies,
): ArenaGenerationExecutor => {
  const observe: ArenaGenerationObserver['observeArenaGeneration'] = (observation) => {
    try {
      dependencies.observer?.observeArenaGeneration(observation);
    } catch {
      // Observability is deliberately fail-soft.
    }
  };
  const preflight: NonNullable<ArenaGenerationExecutor['preflight']> = async ({
    request,
    actorKey,
    generationRequestId,
    payload,
  }): Promise<PreflightedArenaGeneration | ArenaGenerationAuditableRejection | Response> => {
    const infrastructureFailure = validateInfrastructureBudget(payload);
    if (infrastructureFailure) return infrastructureFailure.response;
    const authorizedPayload = dependencies.preparePayload
      ? await dependencies.preparePayload({
        request,
        actorKey,
        generationRequestId,
        payload: { ...payload },
      })
      : { ...payload };
    if (authorizedPayload instanceof Response) return authorizedPayload;
    if (isArenaGenerationAuditableRejection(authorizedPayload)) return authorizedPayload;
    const invalid = validatePayload(authorizedPayload);
    if (invalid) {
      return auditablePvpRejection({
        actorKey,
        generationRequestId,
        payload: authorizedPayload,
        response: invalid.response,
        code: invalid.code,
        stage: 'payload-validation',
      });
    }
    const materializationPayload = { ...authorizedPayload };
    delete materializationPayload.adjudicationResults;
    if (materializationPayload.strictRandomMatch === true) {
      if (!dependencies.matchStrict) return jsonResponse({code: 'STRICT_UNAVAILABLE', error: '当前环境不支持严格排位'}, 503);
      // Check safety on the authoritative pair once, after winning the reservation.
      return { semanticPayload: redactArenaGenerationSemanticPayload(authorizedPayload), materializationPayload };
    }
    const safetyStartedAt = performance.now();
    let safetyResponse: Response | null;
    try {
      safetyResponse = await dependencies.checkSafety({
        request,
        actorKey,
        payload: materializationPayload,
      });
      observe({
        event: 'phase',
        phase: 'safety',
        outcome: 'success',
        durationMs: performance.now() - safetyStartedAt,
      });
    } catch (error) {
      observe({
        event: 'phase',
        phase: 'safety',
        outcome: 'failure',
        durationMs: performance.now() - safetyStartedAt,
      });
      throw error;
    }
    if (safetyResponse) {
      return safetyResponse.status === 400
        ? auditablePvpRejection({
          actorKey,
          generationRequestId,
          payload: authorizedPayload,
          response: safetyResponse,
          code: 'ARENA_CONTENT_POLICY_REJECTED',
          stage: 'safety-policy',
        })
        : safetyResponse;
    }
    return {
      semanticPayload: redactArenaGenerationSemanticPayload(authorizedPayload),
      materializationPayload,
    };
  };

  const materialize: NonNullable<ArenaGenerationExecutor['materialize']> = async ({
    request,
    reservedGenerationId,
    reservationPayloadHash,
    generationRequestId,
    actorKey,
    payload,
    preparationSeed,
    preparationVersion,
  }): Promise<MaterializedArenaGeneration | Response> => {
    if (preparationVersion !== ARENA_GENERATION_MATERIALIZATION_VERSION) {
      return jsonResponse({
        code: 'ARENA_MATERIALIZATION_VERSION_UNSUPPORTED',
        error: 'Generation materialization version unsupported',
      }, 503);
    }
    const random = await createSeededRandom(preparationSeed);
    const executionPayload = { ...payload };
    delete executionPayload.adjudicationResults;
    if (payload.strictRandomMatch === true) {
      if (!reservedGenerationId || !reservationPayloadHash || !dependencies.matchStrict) return jsonResponse({code: 'STRICT_UNAVAILABLE', error: '缺少可信排位请求'}, 503);
      const rejection = await dependencies.matchStrict({ generationId: reservedGenerationId, generationRequestId, payloadHash: reservationPayloadHash, request, actorKey, payload: executionPayload });
      if (rejection) return rejection;
      const safety = await dependencies.checkSafety({ request, actorKey, payload: executionPayload });
      if (safety) return safety;
    }
    if (
      Array.isArray(payload.adjudicationEvents)
      && payload.adjudicationEvents.length > 0
    ) {
      executionPayload.adjudicationResults = resolveAdjudicationEvents(
        payload.adjudicationEvents,
        random,
      );
    }
    const promptStartedAt = performance.now();
    let prepared: ArenaGenerationPrompt;
    try {
      prepared = await dependencies.buildPrompt({ actorKey, payload: executionPayload, random });
      observe({
        event: 'phase',
        phase: 'prompt',
        outcome: 'success',
        durationMs: performance.now() - promptStartedAt,
      });
    } catch (error) {
      observe({
        event: 'phase',
        phase: 'prompt',
        outcome: 'failure',
        durationMs: performance.now() - promptStartedAt,
      });
      throw error;
    }
    const promptBudget = evaluateArenaPromptBudget({
      fundingMode: resolveFundingMode(executionPayload),
      // Count the system role too, otherwise package targets would be budgeted
      // on strictly less text than actually reaches the provider.
      prompt: prepared.systemPrompt ? `${prepared.systemPrompt}\n\n${prepared.prompt}` : prepared.prompt,
    });
    if (!promptBudget.allowed) {
      return jsonResponse({
        code: 'ARENA_PROMPT_BUDGET_EXCEEDED',
        error: '最终 Prompt 超过当前渠道允许的估算 token 预算',
        estimatedPromptTokens: promptBudget.estimatedPromptTokens,
        maxEstimatedPromptTokens: promptBudget.maxEstimatedPromptTokens,
      }, 413);
    }
    prepared = {
      ...prepared,
      metadata: {
        ...prepared.metadata,
        estimatedPromptTokens: promptBudget.estimatedPromptTokens,
      },
    };
    const reporterInfo = prepared.metadata.reporterInfo;
    const streamMeta = {
      reportFormat: prepared.metadata.reportFormat === 'web' ? 'web' : 'markdown',
      ...(prepared.metadata.webPackageRef ? { webPackageRef: prepared.metadata.webPackageRef } : {}),
      ...(typeof executionPayload.mode === 'string' && executionPayload.mode.trim()
        ? { mode: executionPayload.mode.trim() }
        : {}),
      ...(typeof executionPayload.scenarioTitle === 'string'
        && executionPayload.scenarioTitle.trim()
        ? { scenarioDisplayName: executionPayload.scenarioTitle.trim() }
        : {}),
      ...(typeof executionPayload.language === 'string' && executionPayload.language.trim()
        ? { language: executionPayload.language.trim() }
        : {}),
      ...(typeof executionPayload.customStoryLength === 'string'
        && executionPayload.customStoryLength.trim()
        ? { storyLength: executionPayload.customStoryLength.trim() }
        : typeof executionPayload.storyLength === 'string'
          && executionPayload.storyLength.trim()
          ? { storyLength: executionPayload.storyLength.trim() }
          : {}),
      ...(isWebArenaOutputContract(prepared.metadata.outputContract)
        || prepared.metadata.outputContract === 'structured-report'
        || prepared.metadata.outputContract === 'stream-markdown'
        ? { outputContract: prepared.metadata.outputContract }
        : {}),
      ...(reporterInfo && typeof reporterInfo === 'object' && !Array.isArray(reporterInfo)
        ? { reporterInfo }
        : {}),
      ...(typeof prepared.metadata.userGuidance === 'string'
        && prepared.metadata.userGuidance.trim()
        ? { userGuidance: prepared.metadata.userGuidance.trim() }
        : {}),
      ...(Array.isArray(prepared.metadata.characterGuidances)
        && prepared.metadata.characterGuidances.length > 0
        ? { characterGuidances: prepared.metadata.characterGuidances }
        : {}),
      ...(Array.isArray(prepared.metadata.adjudicationResults)
        && prepared.metadata.adjudicationResults.length > 0
        ? { adjudicationResults: prepared.metadata.adjudicationResults }
        : {}),
      ...(typeof prepared.metadata.narrativeHistoryReadCount === 'number'
        ? { narrativeHistoryReadCount: prepared.metadata.narrativeHistoryReadCount }
        : {}),
    };
    return {
      executionPayload: {
        ...executionPayload,
        [PREPARED_PAYLOAD_KEY]: prepared,
      },
      responseHeaders: {
        'X-Mahoshojo-Stream-Meta': encodeURIComponent(JSON.stringify(streamMeta)),
      },
    };
  };

  const prepare: NonNullable<ArenaGenerationExecutor['prepare']> = async (input): Promise<
    PreparedArenaGeneration | ArenaGenerationAuditableRejection | Response
  > => {
    const preflighted = await preflight(input);
    if (preflighted instanceof Response) return preflighted;
    if (isArenaGenerationAuditableRejection(preflighted)) return preflighted;
    const seedBytes = crypto.getRandomValues(new Uint8Array(32));
    const preparationSeed = Array.from(
      seedBytes,
      (byte) => byte.toString(16).padStart(2, '0'),
    ).join('');
    const materialized = await materialize({
      ...input,
      payload: preflighted.materializationPayload,
      preparationSeed,
      preparationVersion: ARENA_GENERATION_MATERIALIZATION_VERSION,
    });
    if (materialized instanceof Response) return materialized;
    if (isArenaGenerationAuditableRejection(materialized)) return materialized;
    return { ...materialized, semanticPayload: preflighted.semanticPayload };
  };

  const execute = async (
    input: ArenaGenerationExecutionInput,
  ): Promise<GenerationTerminal> => {
    const prepared = readPrepared(input.payload);
    const executionMetadata = { ...prepared.metadata };
    const decoder = new TextDecoder();
    const outputEncoder = new TextEncoder();
    let outputBytes = 0;
    let markdown = '';
    let webPackage: WebPackageArtifact | undefined;
    let telemetry: Record<string, unknown> = {};
    let reasoningEnded = false;
    let reasoningEventCount = 0;
    let reasoningChars = 0;
    let reasoningTextSeen = false;
    let reasoningOperation = Promise.resolve();
    let reasoningFailure: unknown = null;
    let finalizationStarted = false;
    let durableFinalizationAttempted = false;
    let finalizationClaimIndeterminate = false;
    let finalizationResult: ArenaGenerationFinalizationResult | null = null;
    let claimedCancellationCode: string | null = null;
    let providerStartedAt: number | null = null;
    let providerSettled = false;
    const projector = createArenaStreamProjector({
      expectsMeta: prepared.metadata.expectsMeta === true,
      strictTrailer: Boolean(prepared.metadata.webPackageRef),
      recoverMarkdown: prepared.metadata.outputContract === 'stream-markdown',
      combatants: input.payload.combatants,
    });

    const consumeOutputBudget = (text: string): void => {
      outputBytes += outputEncoder.encode(text).byteLength;
      if (outputBytes > ARENA_RESOURCE_BUDGET.maxOutputBytes) {
        throw new ArenaOutputBudgetExceededError();
      }
    };

    const emit = async (event: GenerationEventInput): Promise<void> => input.emit(event);
    const observeReasoningDiagnostics = (status: 'done' | 'unavailable'): void => {
      observe({
        event: 'reasoning',
        generationId: input.generationId,
        status,
        eventCount: reasoningEventCount,
        chars: reasoningChars,
      });
    };
    const queueReasoningEvent = (event: ArenaReasoningEvent): Promise<void> => {
      if (reasoningFailure) return Promise.reject(reasoningFailure);
      let projected: GenerationEventInput;
      try {
        if (event.type === 'reasoning-start') {
          reasoningEventCount += 1;
          projected = {
            type: 'reasoning',
            data: { source: 'sdk', status: 'thinking', chunk: '' },
          };
        } else if (event.type === 'reasoning-delta') {
          reasoningEventCount += 1;
          consumeOutputBudget(event.text);
          if (event.text.trim()) reasoningTextSeen = true;
          reasoningChars += event.text.length;
          projected = {
            type: 'reasoning',
            data: { source: 'sdk', status: 'thinking', chunk: event.text },
          };
        } else {
          reasoningEnded = true;
          observeReasoningDiagnostics(reasoningTextSeen ? 'done' : 'unavailable');
          projected = {
            type: 'reasoning_done',
            data: { source: 'sdk', status: reasoningTextSeen ? 'done' : 'unavailable' },
          };
        }
      } catch (error) {
        reasoningFailure = error;
        return Promise.reject(error);
      }
      reasoningOperation = reasoningOperation
        .then(() => emit(projected))
        .catch((error: unknown) => {
          reasoningFailure ??= error;
          throw error;
        });
      return reasoningOperation;
    };
    const flushReasoningEvents = async (): Promise<void> => {
      await reasoningOperation;
      if (reasoningFailure) throw reasoningFailure;
    };
    const finalizeOnce = async (
      status: ArenaGenerationFinalizationInput['status'],
      errorCode: string | null,
    ): Promise<ArenaGenerationFinalizationResult> => {
      if (finalizationStarted) throw new Error('ARENA_GENERATION_FINALIZATION_REENTRY');
      finalizationStarted = true;
      const startedAt = performance.now();
      let recordedSuccess = false;
      try {
        const terminal: GenerationTerminal = {
          status,
          ...(errorCode ? { code: errorCode } : {}),
          ...(status === 'completed' && webPackage ? { webPackage } : {}),
        };
        finalizationClaimIndeterminate = true;
        const claim = await input.claimFinalization(terminal);
        finalizationClaimIndeterminate = false;
        if (claim.kind === 'cancelled') {
          claimedCancellationCode = generationCancelCode(claim.cancelReason ?? 'user');
          durableFinalizationAttempted = true;
          finalizationResult = await dependencies.finalize({
            generationId: input.generationId,
            generationRequestId: input.generationRequestId,
            actorKey: input.actorKey,
            payloadHash: input.payloadHash,
            payload: input.payload,
            metadata: executionMetadata,
            markdown,
            telemetry,
            status: 'cancelled',
            errorCode: claimedCancellationCode,
            signal: input.signal,
          });
          observe({
            event: 'phase',
            generationId: input.generationId,
            phase: 'finalization',
            outcome: 'success',
            durationMs: performance.now() - startedAt,
          });
          recordedSuccess = true;
          throw new Error('ARENA_GENERATION_CANCELLED');
        }
        if (claim.kind !== 'claimed') {
          throw new Error('ARENA_GENERATION_FINALIZATION_OWNERSHIP_LOST');
        }
        durableFinalizationAttempted = true;
        const result = await dependencies.finalize({
          generationId: input.generationId,
          generationRequestId: input.generationRequestId,
          actorKey: input.actorKey,
          payloadHash: input.payloadHash,
          payload: input.payload,
          metadata: executionMetadata,
          markdown,
          telemetry,
          status,
          errorCode,
          signal: input.signal,
        });
        finalizationResult = result;
        observe({
          event: 'phase',
          generationId: input.generationId,
          phase: 'finalization',
          outcome: 'success',
          durationMs: performance.now() - startedAt,
        });
        recordedSuccess = true;
        return result;
      } catch (error) {
        if (!recordedSuccess) {
          observe({
            event: 'phase',
            generationId: input.generationId,
            phase: 'finalization',
            outcome: 'failure',
            durationMs: performance.now() - startedAt,
          });
        }
        throw error;
      }
    };

    try {
      providerStartedAt = performance.now();
      observe({ event: 'provider', generationId: input.generationId, outcome: 'started' });
      const upstream = await dependencies.generate({
        generationId: input.generationId,
        payload: input.payload,
        prompt: prepared.prompt,
        ...(prepared.systemPrompt ? { systemPrompt: prepared.systemPrompt } : {}),
        signal: input.signal,
        onReasoning: queueReasoningEvent,
      });
      telemetry = upstream.telemetry;
      await flushReasoningEvents();
      const reader = upstream.body.getReader();
      try {
        while (true) {
          const next = await readWithAbort(reader, input.signal);
          await flushReasoningEvents();
          if (next.done) break;
          const chunk = decoder.decode(next.value, { stream: true });
          if (!chunk) continue;
          consumeOutputBudget(chunk);
          for (const projected of projector.push(chunk)) {
            markdown += projected;
            await emit({ type: 'markdown', data: { chunk: projected } });
          }
        }
        const tail = decoder.decode();
        if (tail) {
          consumeOutputBudget(tail);
          for (const projected of projector.push(tail)) {
            markdown += projected;
            await emit({ type: 'markdown', data: { chunk: projected } });
          }
        }
      } catch (error) {
        await reader.cancel(error).catch(() => undefined);
        throw error;
      } finally {
        reader.releaseLock();
      }
      for (const projected of projector.finish(telemetry.finishReason === 'stop').markdown) {
        markdown += projected;
        await emit({ type: 'markdown', data: { chunk: projected } });
      }
      await flushReasoningEvents();
      let { metaEvent } = projector.result();
      const { rawTail } = projector.result();
      // Only an actual, unclosed control marker distinguishes a cut trailer from a cut body.
      const metadataTruncated = telemetry.finishReason === 'length'
        && prepared.metadata.outputContract === 'stream-markdown'
        && metaEvent?.type === 'meta_error' && rawTail.length > 0 && !rawTail.includes('-->')
        && Boolean(markdown.trim());
      if (metadataTruncated) executionMetadata.metadataTruncated = true;
      assertStreamCompletion(telemetry, metadataTruncated);
      if (prepared.metadata.webPackageRef) {
        const eventData = metaEvent?.type === 'meta' ? metaEvent.data as Record<string, unknown> : null;
        try {
          const projection = prepared.metadata.webPackagePromptProjection as WebPackagePromptProjection | undefined;
          const { artifact, metaStatus } = await qualifyArenaWebPackageOutput({
            ref: WebPackageRefSchema.parse(prepared.metadata.webPackageRef),
            projection,
            content: markdown,
            meta: eventData?.meta,
            finishReason: telemetry.finishReason,
            controlTail: projector.result().rawTail,
            createOverlay: (content, options) => projection !== undefined
              ? createWebPackageOverlayFromProjection(projection, content, options)
              : createWebPackageOverlay(WebPackageRefSchema.parse(prepared.metadata.webPackageRef), content, options),
          });
          webPackage = artifact;
          executionMetadata.webPackage = webPackage;
          if (metaStatus === 'valid' && eventData) eventData.webPackage = webPackage;
          else metaEvent = { type: 'meta_error', data: { parseOk: false,
            error: ARENA_WEB_PACKAGE_META_ABSENT_MESSAGE } };
        } catch (error) {
          if (error instanceof ArenaWebPackageQualificationError && error.failure === 'meta') {
            throw webPackageOutputError('ARENA_WEB_PACKAGE_OUTPUT_INVALID');
          }
          // The failure kind travels in the code, not in the message: the model
          // output is already retained as plain text, so routing it through the
          // error channel would only widen that surface for no new information.
          executionMetadata.webPackageTargetFailure = isWebPackageTargetError(error) ? error.failure : 'unknown';
          throw webPackageOutputError(webPackageTargetFailureCode(error));
        }
      }
      if (metaEvent) {
        if (
          metaEvent.type === 'meta'
          && metaEvent.data
          && typeof metaEvent.data === 'object'
          && !Array.isArray(metaEvent.data)
        ) {
          executionMetadata.streamMeta = (metaEvent.data as Record<string, unknown>).meta ?? null;
        }
        await emit(metaEvent);
      }
      if (!reasoningEnded) {
        // 与共享 reasoning bridge（node-runtime/reasoning-sse.ts）保持一致：
        // Provider 省略 reasoning-end 时，按是否已交付实际文本判定终态。
        const reasoningStatus = reasoningTextSeen ? 'done' : 'unavailable';
        observeReasoningDiagnostics(reasoningStatus);
        await emit({
          type: 'reasoning_done',
          data: { source: 'sdk', status: reasoningStatus },
        });
      }
      if (!markdown.trim()) {
        providerSettled = true;
        observe({
          event: 'provider',
          generationId: input.generationId,
          outcome: 'failure',
          durationMs: performance.now() - providerStartedAt,
        });
        const finalization = await finalizeOnce('failed', 'EMPTY_STREAM_OUTPUT');
        return {
          status: 'failed',
          code: 'EMPTY_STREAM_OUTPUT',
          resultRef: finalization.resultRef,
        };
      }
      providerSettled = true;
      observe({
        event: 'provider',
        generationId: input.generationId,
        outcome: 'success',
        durationMs: performance.now() - providerStartedAt,
      });
      const finalization = await finalizeOnce('completed', null);
      await emit({ type: 'telemetry', data: telemetry });
      if (finalization.ranking !== null) {
        await emit({ type: 'ranking', data: finalization.ranking });
      }
      return {
        status: 'completed',
        resultRef: finalization.resultRef,
        ...(webPackage ? { webPackage } : {}),
        ...(finalization.persistenceWarning
          ? { persistenceWarning: finalization.persistenceWarning }
          : {}),
      };
    } catch (error) {
      if (!providerSettled && providerStartedAt !== null) {
        providerSettled = true;
        observe({
          event: 'provider',
          generationId: input.generationId,
          outcome: input.signal.aborted ? 'cancelled' : 'failure',
          durationMs: performance.now() - providerStartedAt,
        });
      }
      if (!finalizationStarted && !input.signal.aborted) {
        // Flush the projector's guarded tail on upstream failure as well as normal EOF.
        for (const chunk of projector.finish(false).markdown) {
          markdown += chunk;
          await emit({ type: 'markdown', data: { chunk } }).catch(() => undefined);
        }
        if (prepared.metadata.webPackageRef && projector.result().rawTail) {
          // Failed targets remain fully inspectable; never turn a hidden control suffix into an artifact.
          const tail = projector.result().rawTail;
          markdown += tail;
          await emit({ type: 'markdown', data: { chunk: tail } }).catch(() => undefined);
        }
        // A replay transport failure must not prevent durable failed finalization.
        await emit({ type: 'telemetry', data: telemetry }).catch(() => undefined);
      }
      if (
        (durableFinalizationAttempted || finalizationClaimIndeterminate)
        && finalizationResult === null
      ) {
        throw new ArenaGenerationFinalizationPendingError(error);
      }
      const cancellationFenced = error instanceof Error
        && error.message === 'ARENA_GENERATION_CANCELLED';
      const publicError = readSafePublicAiError(error);
      const code = cancellationFenced
        ? claimedCancellationCode ?? 'USER_CANCELLED'
        : publicError?.code ?? errorCodeOf(error, input.signal);
      const status = input.signal.reason === 'producer_lost'
        ? 'producer_lost'
        : input.signal.aborted || cancellationFenced
          ? 'cancelled'
          : 'failed';
      let finalization: ArenaGenerationFinalizationResult;
      if (finalizationStarted) {
        finalization = finalizationResult ?? { resultRef: null, ranking: null };
      } else {
        try {
          finalization = await finalizeOnce(status, code);
        } catch (finalizationError) {
          if (
            (durableFinalizationAttempted || finalizationClaimIndeterminate)
            && finalizationResult === null
          ) {
            throw new ArenaGenerationFinalizationPendingError(finalizationError);
          }
          throw finalizationError;
        }
      }
      return {
        status,
        code,
        resultRef: finalization.resultRef,
        ...(status === 'failed' && publicError ? { publicError } : {}),
      };
    }
  };

  return Object.freeze({
    finishStrictMatch: dependencies.finishStrictMatch,
    readActiveStrictMatch: dependencies.readActiveStrictMatch,
    readStrictMatchIdentity: dependencies.readStrictMatchIdentity,
    materializationVersion: ARENA_GENERATION_MATERIALIZATION_VERSION,
    preflight,
    materialize,
    prepare,
    execute,
  });
};
