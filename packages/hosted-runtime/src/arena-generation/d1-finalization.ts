import { MAX_GLOBAL_GUIDANCE_LENGTH } from '@mahoshojo/contracts/arena-capabilities';
import { hasArenaWebPackageMeta, hasArenaWebPackageReport } from '@mahoshojo/ai-core/arena-generation';
import type {
  ArenaGenerationRejectedTerminalRecorder,
  ArenaGenerationNoProviderCancellationRecorder,
  ArenaGenerationRejectedTerminalRecordInput,
  ArenaGenerationTerminalRecord,
  ArenaGenerationTerminalStore,
} from '@mahoshojo/hosted-api/arena-generation/service';
import { ARENA_OUTPUT_NOT_ARCHIVED_WARNING, isRoomGenerationAdmission, roomGenerationLegacyPayloadHash } from '@mahoshojo/hosted-api/arena-generation/service';
import { extractArenaMultiplayerParticipation, type ArenaMultiplayerParticipation } from '@mahoshojo/contracts/arena-room';
import { persistArenaGenerationParticipants } from './participants';
import type {
  ArenaTerminalEffectInput,
  ArenaGenerationFinalizationPorts,
  ArenaTerminalClaimInput,
} from './finalization';
import {
  ArenaRoomGenerationResultSchema,
  parseBattleReportRenderSnapshotV1,
} from '@mahoshojo/contracts';
import { parseArenaStructuredReportJson } from './structured-report';
import { buildArenaTerminalEffectIdempotencyKey } from './finalization';
import { isWebArenaOutputContract } from './output-contract';
import { canArchivePartialOutput, completionDiagnostics } from './completion';
import { normalizeUsage } from '../node-runtime/usage';
import type { NodeDataD1Client } from '../node-runtime/data-ports';
import { parseArenaRatingEntityBinding } from './rating-entity-binding';

const OUTPUT_KIND = 'battle_report_generation_output';
const LOCAL_RECONCILIATION_MAX_BYTES = 64 * 1_024;
export const MAX_ARENA_TERMINAL_COMBATANTS = 32;
export const MAX_ARENA_TERMINAL_EXTRA_JSON_BYTES = 96 * 1_024;
const MAX_ARENA_TERMINAL_IMPACTS = 32;

export type ArenaGenerationObjectReadResult =
  | Readonly<{ kind: 'found'; text: string }>
  | Readonly<{ kind: 'not-found' }>;

export type ArenaGenerationObjectStore = {
  put(_input: {
    key: string;
    body: string;
    contentType: string;
    signal: AbortSignal;
  }): Promise<{
    bytes: number;
    storedBytes: number;
    contentEncoding: string | null;
  }>;
  getText(_key: string): Promise<ArenaGenerationObjectReadResult>;
};

export type NodeArenaGenerationPersistenceOptions = {
  getD1Client(): NodeDataD1Client | null;
  objectStore?: ArenaGenerationObjectStore;
  now?: () => Date;
  settleRatings?(_input: {
    generationId: string;
    idempotencyKey: string;
  }): Promise<void>;
  readRanking?(_generationId: string): Promise<unknown | null>;
};

export type NodeArenaRejectedTerminalRecorderOptions = Pick<
  NodeArenaGenerationPersistenceOptions,
  'getD1Client' | 'now'
>;

const sha256 = async (value: string): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
};

const actorUserId = (actorKey: string): number | null => {
  const match = actorKey.match(/^user:(\d+)$/u);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
};

const outputKey = (generationId: string): string => (
  `v1/battle-report-generations/${generationId}/output.md`
);

const numberOf = (value: unknown): number | null => (
  typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : null
);

const integerOf = (value: unknown): number | null => (
  typeof value === 'number' && Number.isSafeInteger(value) ? value : null
);

const stringOf = (value: unknown): string | null => (
  typeof value === 'string' && value.trim() ? value.trim() : null
);

const boundedString = (value: unknown, maxChars: number): string | null => (
  stringOf(value)?.slice(0, maxChars) ?? null
);

const boundedStringArray = (
  value: unknown,
  maxItems: number,
  maxChars: number,
): string[] => Array.isArray(value)
  ? value.slice(0, maxItems).flatMap((item) => {
    const bounded = boundedString(item, maxChars);
    return bounded ? [bounded] : [];
  })
  : [];

const jsonBytes = (value: unknown): number => new TextEncoder().encode(
  JSON.stringify(value),
).byteLength;

const booleanInt = (value: unknown): number | null => (
  typeof value === 'boolean' ? (value ? 1 : 0) : null
);

const recordOf = (value: unknown): Record<string, unknown> | null => (
  value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
);

const parseExtra = (value: unknown): Record<string, unknown> | null => {
  if (typeof value !== 'string' || !value) return null;
  try {
    return recordOf(JSON.parse(value));
  } catch {
    return null;
  }
};

const stableErrorCodeOf = (value: unknown): string | null => {
  const code = stringOf(value);
  return code && /^[A-Z][A-Z0-9_]{1,79}$/u.test(code) ? code : null;
};

const readRejectedTerminalIdentity = async (
  client: NodeDataD1Client,
  input: ArenaGenerationRejectedTerminalRecordInput,
): Promise<'recorded' | 'conflict'> => {
  const result = await client.prepare(`
SELECT id, status, extra_json
FROM battle_report_generations
WHERE id = ?
LIMIT 1
  `.trim()).bind(input.generationId).all({ retry: 'safe-read' });
  const row = result.results[0];
  if (!row) throw new Error('ARENA_REJECTED_TERMINAL_NOT_FOUND');
  const extra = parseExtra(row.extra_json);
  const matches = row.status === 'failed'
    && extra?.generationRequestId === input.generationRequestId
    && extra?.generationOwnerHash === await sha256(input.actorKey)
    && extra?.generationPayloadHash === input.payloadHash
    && extra?.generationTerminalStatus === 'failed'
    && extra?.finalizationCompleted === true
    && extra?.rejectedBeforeProvider === true;
  return matches ? 'recorded' : 'conflict';
};

export const createNodeArenaRejectedTerminalRecorder = (
  options: NodeArenaRejectedTerminalRecorderOptions,
): ArenaGenerationRejectedTerminalRecorder => Object.freeze({
  async record(
    input: ArenaGenerationRejectedTerminalRecordInput,
  ): Promise<{ kind: 'recorded' } | { kind: 'conflict' }> {
    const client = options.getD1Client();
    if (!client) throw new Error('ARENA_D1_UNAVAILABLE');
    const endedAt = (options.now ?? (() => new Date()))();
    const startedAtMs = Date.parse(input.startedAt);
    const durationMs = Number.isFinite(startedAtMs)
      ? Math.max(0, endedAt.getTime() - startedAtMs)
      : 0;
    const extraJson = JSON.stringify({
      generationRequestId: boundedString(input.generationRequestId, 128),
      generationOwnerHash: await sha256(input.actorKey),
      generationPayloadHash: boundedString(input.payloadHash, 128),
      generationTerminalStatus: 'failed',
      finalizationCompleted: true,
      rejectedBeforeProvider: true,
      rejectionCode: boundedString(input.code, 80),
      rejectionStage: boundedString(input.stage, 80),
    });
    let inserted: Awaited<ReturnType<ReturnType<NodeDataD1Client['prepare']>['run']>>;
    try {
      inserted = await client.prepare(`
INSERT OR IGNORE INTO battle_report_generations (
  id, started_at, ended_at, duration_ms, status, generation_mode, endpoint,
  mode, user_id, pvp_room_id, pvp_match_id, pvp_round_id, extra_json,
  created_at, updated_at
)
VALUES (?, ?, ?, ?, 'failed', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `.trim()).bind(
        input.generationId,
        input.startedAt,
        endedAt.toISOString(),
        durationMs,
        input.generationMode,
        boundedString(input.endpoint, 128) ?? 'api/generate-battle-story',
        boundedString(input.mode, 64) ?? 'classic',
        actorUserId(input.actorKey),
        boundedString(input.pvpContext.roomId, 128),
        boundedString(input.pvpContext.matchId, 128),
        boundedString(input.pvpContext.roundId, 128),
        extraJson,
        endedAt.toISOString(),
        endedAt.toISOString(),
      ).run({ retry: 'none' });
    } catch (error) {
      try {
        const reconciled = await readRejectedTerminalIdentity(client, input);
        return { kind: reconciled };
      } catch {
        throw error;
      }
    }
    if ((numberOf(inserted.meta.changes) ?? 0) > 0) return { kind: 'recorded' };
    return { kind: await readRejectedTerminalIdentity(client, input) };
  },
});

/** Terminal-only cancellation writer. The caller must hold the trusted Room
 * fence and prove either never-bound ownership or an atomic reserved cancel. */
export const createNodeArenaNoProviderCancellationRecorder = (
  options: Pick<NodeArenaGenerationPersistenceOptions, 'getD1Client' | 'now'>,
): ArenaGenerationNoProviderCancellationRecorder => Object.freeze<ArenaGenerationNoProviderCancellationRecorder>({
  async record(input) {
    const client = options.getD1Client();
    if (!client) return { kind: 'unavailable' };
    const admission = input.admission;
    if (!isRoomGenerationAdmission(admission)) return { kind: 'conflict' };
    let payloadHash: string;
    try { payloadHash = roomGenerationLegacyPayloadHash(admission); } catch { return { kind: 'conflict' }; }
    const acceptedHashes = new Set([payloadHash, ...(input.acceptedPayloadHashes ?? [])]);
    if ([...acceptedHashes].some((hash) => !/^[a-f0-9]{64}$/u.test(hash))) return { kind: 'conflict' };
    const ownerHash = await sha256(`pvp-room:${admission.roomId}`);
    const endedAt = (options.now ?? (() => new Date()))();
    const extraJson = JSON.stringify({
      generationRequestId: admission.generationRequestId,
      generationOwnerHash: ownerHash,
      generationPayloadHash: payloadHash,
      generationTerminalStatus: 'cancelled',
      finalizationCompleted: true,
      errorCode: 'USER_CANCELLED',
      resultRef: null,
      cancelledBeforeProvider: 'room-generation-no-provider-cancel-v1',
    });
    const reconcile = async (): Promise<Awaited<ReturnType<ArenaGenerationNoProviderCancellationRecorder['record']>>> => {
      try {
        const result = await client.prepare(`
SELECT id, status, extra_json
FROM battle_report_generations
WHERE id = ?
LIMIT 1
        `.trim()).bind(admission.generationId).all({ retry: 'safe-read' });
        const row = result.results[0];
        if (!row) return { kind: 'unknown' };
        const extra = parseExtra(row.extra_json);
        if (row.id !== admission.generationId || !extra || extra.generationOwnerHash !== ownerHash
          || extra.generationRequestId !== admission.generationRequestId
          || typeof extra.generationPayloadHash !== 'string' || !acceptedHashes.has(extra.generationPayloadHash)) return { kind: 'conflict' };
        if (extra.finalizationCompleted !== true) return { kind: 'pending' };
        const terminal = logicalTerminalStatus(row, extra);
        if (!terminal) return { kind: 'pending' };
        return terminal === 'cancelled' && row.status === 'aborted'
          && extra.cancelledBeforeProvider === 'room-generation-no-provider-cancel-v1'
          && extra.errorCode === 'USER_CANCELLED'
          ? { kind: 'recorded' } : { kind: 'already-terminal' };
      } catch { return { kind: 'unknown' }; }
    };
    try {
      const inserted = await client.prepare(`
INSERT OR IGNORE INTO battle_report_generations (
  id, started_at, ended_at, duration_ms, status, generation_mode, endpoint,
  mode, user_id, pvp_room_id, pvp_match_id, pvp_round_id, output_chars, output_bytes,
  extra_json, created_at, updated_at
)
VALUES (?, ?, ?, ?, 'aborted', 'stream', 'api/arena/generate-stream', ?, NULL, ?, ?, 'attempt-1', 0, 0, ?, ?, ?)
      `.trim()).bind(
        admission.generationId, admission.startedAt, endedAt.toISOString(),
        Math.max(0, endedAt.getTime() - Date.parse(admission.startedAt)), admission.mode,
        admission.roomId, admission.generationId, extraJson, endedAt.toISOString(), endedAt.toISOString(),
      ).run({ retry: 'none' });
      if (inserted.success && (numberOf(inserted.meta.changes) ?? 0) > 0) return { kind: 'recorded' };
    } catch {
      // The write may have committed. Its exact identity is the only retry proof.
    }
    return reconcile();
  },
});

const streamReport = (metadata: Record<string, unknown>): Record<string, unknown> | null => {
  const streamMeta = recordOf(metadata.streamMeta);
  return recordOf(streamMeta?.meta)?.report as Record<string, unknown> | null
    ?? recordOf(streamMeta?.report);
};

const streamImpacts = (metadata: Record<string, unknown>): Array<Record<string, unknown>> => {
  const streamMeta = recordOf(metadata.streamMeta);
  const meta = recordOf(streamMeta?.meta) ?? streamMeta;
  return Array.isArray(meta?.impacts)
    ? meta.impacts.flatMap((value) => recordOf(value) ? [recordOf(value)!] : [])
    : [];
};

const structuredReport = (
  input: Pick<ArenaTerminalClaimInput, 'markdown' | 'payload'>,
): Record<string, unknown> | null => parseArenaStructuredReportJson(input.markdown, {
  enableImpacts: input.payload.writeArenaHistory === true || input.payload.writeCurrentState === true,
  enableImpactText: input.payload.writeArenaHistory === true,
  enableCurrentState: input.payload.writeCurrentState === true,
});

const terminalReport = (
  input: Pick<ArenaTerminalClaimInput, 'metadata' | 'markdown' | 'payload'>,
): Record<string, unknown> | null => streamReport(input.metadata)
  ?? (isWebArenaOutputContract(input.metadata.outputContract) ? null : structuredReport(input));

const terminalImpacts = (
  input: Pick<ArenaTerminalClaimInput, 'metadata' | 'markdown' | 'payload'>,
): Array<Record<string, unknown>> => {
  const streamed = streamImpacts(input.metadata);
  if (streamed.length > 0) return streamed;
  const report = isWebArenaOutputContract(input.metadata.outputContract) ? null : structuredReport(input);
  return Array.isArray(report?.impacts)
    ? report.impacts.flatMap((value) => recordOf(value) ? [recordOf(value)!] : [])
    : [];
};

const headlineFromMarkdown = (markdown: string): string | null => {
  for (const line of markdown.split(/\r?\n/u)) {
    const match = line.trim().match(/^#{1,3}\s+(.+)$/u);
    if (match?.[1]) return match[1].trim().slice(0, 300);
  }
  return null;
};

const winnerFromMarkdown = (markdown: string): string | null => {
  const lines = markdown.split(/\r?\n/u);
  const index = lines.findIndex((line) => /^##\s*(?:胜利者|winner)\s*$/iu.test(line.trim()));
  if (index < 0) return null;
  for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
    const value = lines[cursor]?.trim();
    if (!value) continue;
    if (value.startsWith('#')) return null;
    return value.replace(/^[>*_`\s-]+|[>*_`\s-]+$/gu, '').slice(0, 300) || null;
  }
  return null;
};

const terminalStatus = (value: ArenaTerminalClaimInput['status']): string => (
  value === 'cancelled' ? 'aborted' : value === 'producer_lost' ? 'failed' : value
);

const generationAuditContext = (serverContext: Record<string, unknown> | null): {
  generationMode: 'stream' | 'non-stream';
  endpoint: string;
} => {
  const endpoint = stringOf(serverContext?.endpoint);
  if (endpoint === 'api/arena/generate') {
    return { generationMode: 'non-stream', endpoint };
  }
  if (endpoint === 'api/generate-battle-story') {
    return { generationMode: 'non-stream', endpoint };
  }
  if (endpoint === 'api/arena/session/generate-next') {
    return { generationMode: 'stream', endpoint };
  }
  return { generationMode: 'stream', endpoint: 'api/arena/generate-stream' };
};

const buildExtraJson = async (
  input: ArenaTerminalClaimInput,
): Promise<Record<string, unknown>> => {
  const serverContext = recordOf(input.payload.__arenaServerContextV1);
  const season = recordOf(serverContext?.season);
  const seasonAuthorityAvailable = season?.authorityAvailable === true;
  const scenarioFileName = stringOf(input.payload.scenarioFileName);
  const safeScenarioFileName = scenarioFileName
    && scenarioFileName.length <= 128
    && !scenarioFileName.includes('/')
    && !scenarioFileName.includes('\\')
    && !scenarioFileName.includes('..')
    ? scenarioFileName
    : null;
  const boundedCombatants = Array.isArray(input.payload.combatants)
    ? input.payload.combatants.slice(0, MAX_ARENA_TERMINAL_COMBATANTS)
    : [];
  const combatantsFallback = boundedCombatants
    .map((value, sortIndex) => {
      const combatant = recordOf(value);
      const data = recordOf(combatant?.data);
      const roomCombatantKey = boundedString(combatant?.roomCombatantKey, 512);
      const nativeSignature = combatant?.isNative === true
        ? boundedString(data?.signature, 512)
        : null;
      return {
        sortIndex,
        ...(roomCombatantKey && /^(data-card|preset|host-local):.+$/u.test(roomCombatantKey)
          ? { roomCombatantKey }
          : {}),
        name: boundedString(data?.codename, 300)
          ?? boundedString(data?.name, 300)
          ?? `未知角色#${sortIndex + 1}`,
        type: boundedString(combatant?.type, 64),
        templateId: boundedString(combatant?.filename, 256)
          ?? boundedString(data?.templateId, 256),
        isNative: combatant?.isNative === true,
        ...(nativeSignature ? { nativeSignature } : {}),
        isPreset: combatant?.isPreset === true,
        teamId: numberOf(combatant?.teamId),
        characterGuidance: boundedString(combatant?.characterGuidance, 100),
        dataCardId: boundedString(combatant?.sourceDataCardId, 128),
        dataCardUpdatedAt: boundedString(combatant?.sourceDataCardUpdatedAt, 128),
      };
    });
  const report = terminalReport(input);
  const officialReport = recordOf(report?.officialReport);
  const scenario = recordOf(input.payload.scenario);
  const snapshotReporterInfo = recordOf(input.metadata.reporterInfo);
  const battleReportRenderSnapshotV1 = parseBattleReportRenderSnapshotV1({
    version: 1,
    ...(isWebArenaOutputContract(input.metadata.outputContract) ? { reportFormat: 'web' } : {}),
    ...(input.metadata.webPackage ? { webPackage: input.metadata.webPackage } : {}),
    ...(snapshotReporterInfo ? {
      reporterInfo: {
        name: snapshotReporterInfo.name,
        publication: snapshotReporterInfo.publication,
      },
    } : {}),
    ...(typeof input.metadata.userGuidance === 'string'
      ? { userGuidance: input.metadata.userGuidance }
      : {}),
    ...(Array.isArray(input.metadata.characterGuidances)
      ? { characterGuidances: input.metadata.characterGuidances }
      : {}),
    ...(Array.isArray(input.metadata.adjudicationResults)
      ? { adjudicationResults: input.metadata.adjudicationResults }
      : {}),
    ...(typeof input.metadata.narrativeHistoryReadCount === 'number'
      ? { narrativeHistoryReadCount: input.metadata.narrativeHistoryReadCount }
      : {}),
  }) ?? (isWebArenaOutputContract(input.metadata.outputContract)
    ? parseBattleReportRenderSnapshotV1({ version: 1, reportFormat: 'web',
      ...(input.metadata.webPackage ? { webPackage: input.metadata.webPackage } : {}) })
    : null);
  const impactRosterQueues = new Map<string, number[]>();
  for (const combatant of combatantsFallback) {
    const key = combatant.name.replace(/\s+/gu, '').toLocaleLowerCase();
    const indexes = impactRosterQueues.get(key) ?? [];
    indexes.push(combatant.sortIndex);
    impactRosterQueues.set(key, indexes);
  }
  const reportOnly = Boolean(input.metadata.webPackageRef) && !hasArenaWebPackageMeta(input.metadata.streamMeta);
  const reconciliationCandidate = {
    report: {
      headline: boundedString(report?.headline, 300) ?? (isWebArenaOutputContract(input.metadata.outputContract) ? null : headlineFromMarkdown(input.markdown)) ?? '',
      mode: boundedString(input.payload.mode, 64) ?? 'classic',
      officialReport: {
        winner: boundedString(report?.winner, 300)
          ?? boundedString(officialReport?.winner, 300)
          ?? (isWebArenaOutputContract(input.metadata.outputContract) ? null : winnerFromMarkdown(input.markdown))
          ?? '',
      },
    },
    impacts: terminalImpacts(input).slice(0, MAX_ARENA_TERMINAL_IMPACTS).flatMap((impact) => {
      const characterName = boundedString(impact.characterName, 300);
      if (!characterName) return [];
      const hasCombatantIndex = Object.prototype.hasOwnProperty.call(impact, 'combatantIndex');
      const explicitIndex = integerOf(impact.combatantIndex);
      const hasValidExplicitIndex = explicitIndex !== null
        && explicitIndex >= 0
        && explicitIndex < combatantsFallback.length;
      if (hasCombatantIndex && !hasValidExplicitIndex) return [];
      if (hasValidExplicitIndex && explicitIndex !== null) {
        const explicitCombatant = combatantsFallback[explicitIndex];
        const explicitKey = explicitCombatant?.name.replace(/\s+/gu, '').toLocaleLowerCase();
        const explicitQueue = explicitKey ? impactRosterQueues.get(explicitKey) : undefined;
        const queuedPosition = explicitQueue?.indexOf(explicitIndex) ?? -1;
        if (explicitQueue && queuedPosition >= 0) explicitQueue.splice(queuedPosition, 1);
      }
      const combatantIndex = hasValidExplicitIndex
        ? explicitIndex
        : impactRosterQueues
          .get(characterName.replace(/\s+/gu, '').toLocaleLowerCase())
          ?.shift();
      return [{
        ...(combatantIndex === undefined ? {} : { combatantIndex }),
        characterName,
        impact: boundedString(impact.impact, 2_000),
        currentStateSummary: boundedString(impact.currentStateSummary, 2_000),
      }];
    }),
    userGuidance: boundedString(input.payload.userGuidance, MAX_GLOBAL_GUIDANCE_LENGTH),
    scenario: {
      title: boundedString(scenario?.title, 300) ?? boundedString(scenario?.name, 300),
      isNative: serverContext?.scenarioNative === true,
    },
    writeArenaHistory: !reportOnly && input.payload.writeArenaHistory === true,
    writeCurrentState: !reportOnly && input.payload.writeCurrentState === true,
  };
  const localCardReconciliation = reportOnly
    ? { available: false, reason: 'metadata_unavailable' }
    : jsonBytes(reconciliationCandidate) <= LOCAL_RECONCILIATION_MAX_BYTES
    ? reconciliationCandidate
    : {
      available: false,
      reason: 'manifest_budget_exceeded',
    };
  const authority = {
    // Server-owned admission evidence stays bounded and survives compact fallback.
    ratingEntityBinding: parseArenaRatingEntityBinding(serverContext?.ratingEntityBinding),
    arenaFreeRankingEnabled: !reportOnly && input.payload.arenaFreeRankingEnabled === true,
    arenaMultiplayer: extractArenaMultiplayerParticipation(input.payload.multiplayerGenerationSnapshot, input.actorKey),
    generationRequestId: boundedString(input.generationRequestId, 128),
    generationOwnerHash: await sha256(input.actorKey),
    generationPayloadHash: boundedString(input.payloadHash, 128),
    generationTerminalStatus: input.status,
    finalizationCompleted: false,
    completion: completionDiagnostics(input.telemetry),
    ...(input.errorCode === 'AI_OUTPUT_TRUNCATED' && input.metadata.metadataTruncated === true
      ? { metadataTruncated: true } : {}),
    usageDetails: normalizeUsage(input.telemetry.usage),
    partialOutput: canArchivePartialOutput(input) && Boolean(input.markdown.trim()),
    resultRef: boundedString(input.resultRef, 512),
    persistenceWarning: input.persistenceWarning ?? null,
    errorCode: boundedString(input.errorCode, 80),
  };
  const candidate = {
    ...authority,
    arenaStrictPolicy: seasonAuthorityAvailable && serverContext?.strictRandomMatch === true ? 'random:v1' : 'free:v1',
    seasonId: seasonAuthorityAvailable ? boundedString(season?.seasonId, 128) : null,
    seasonMode: seasonAuthorityAvailable && boundedString(season?.mode, 64) !== 'classic'
      ? boundedString(season?.mode, 64)
      : null,
    seasonStoryGuidance: seasonAuthorityAvailable ? boundedString(season?.storyGuidance, 4_000) : null,
    seasonScenarioPreset: seasonAuthorityAvailable
      ? boundedString(season?.scenarioPresetFilename, 128)
      : null,
    seasonQuestionnaireLoreAllowed: seasonAuthorityAvailable
      && season?.questionnaireLoreAllowed === true
      ? true
      : null,
    seasonQuestionnaireLorePresetIds: seasonAuthorityAvailable
      ? boundedStringArray(season?.questionnaireLorePresetIds, 50, 128)
      : [],
    readNarrativeHistory: input.payload.readNarrativeHistory === true,
    narrativeHistoryReadLimit: numberOf(input.payload.narrativeHistoryReadLimit),
    narrativeHistoryReadCount: numberOf(input.payload.narrativeHistoryReadCount) ?? 0,
    questionnaireLoreEnabled: input.payload.questionnaireLoreEnabled === true,
    questionnaireLoreIds: boundedStringArray(input.payload.questionnaireLoreIds, 50, 128),
    scenarioFileName: safeScenarioFileName,
    auxScenarioCount: Array.isArray(input.payload.auxScenarios)
      ? input.payload.auxScenarios.length
      : 0,
    materialCount: Array.isArray(input.payload.materials) ? input.payload.materials.length : 0,
    materialSourceTypes: boundedStringArray(input.payload.materialSourceTypes, 10, 64),
    resolvedModelOverride: boundedString(input.telemetry.model, 256),
    combatantsFallback,
    localCardReconciliation,
    ...(battleReportRenderSnapshotV1 ? { battleReportRenderSnapshotV1 } : {}),
  };
  if (jsonBytes(candidate) <= MAX_ARENA_TERMINAL_EXTRA_JSON_BYTES) return candidate;
  const compact = {
    ...authority,
    combatantsFallback,
    ...(battleReportRenderSnapshotV1 ? { battleReportRenderSnapshotV1 } : {}),
    localCardReconciliation: {
      available: false,
      reason: 'manifest_budget_exceeded',
    },
  };
  if (jsonBytes(compact) <= MAX_ARENA_TERMINAL_EXTRA_JSON_BYTES) return compact;
  return {
    ...authority,
    combatantsFallback: [],
    ...(battleReportRenderSnapshotV1 ? { battleReportRenderSnapshotV1 } : {}),
    localCardReconciliation: {
      available: false,
      reason: 'manifest_budget_exceeded',
    },
  };
};

const readStoredClaim = async (
  client: NodeDataD1Client,
  input: ArenaTerminalClaimInput,
): Promise<{
  resultRef: string | null;
  finalized: boolean;
  status: string | null;
}> => {
  const result = await client.prepare(`
SELECT id, status, extra_json
FROM battle_report_generations
WHERE id = ?
LIMIT 1
  `.trim()).bind(input.generationId).all({ retry: 'safe-read' });
  const row = result.results[0];
  const extra = parseExtra(row?.extra_json);
  if (
    !row
    || extra?.generationRequestId !== input.generationRequestId
    || extra?.generationOwnerHash !== await sha256(input.actorKey)
    || extra?.generationPayloadHash !== input.payloadHash
  ) throw new Error('ARENA_TERMINAL_CLAIM_CONFLICT');
  return {
    resultRef: stringOf(extra.resultRef),
    finalized: extra.finalizationCompleted === true,
    status: stringOf(extra.generationTerminalStatus),
  };
};

type StoredTerminalRow = Record<string, unknown>;

const readStoredTerminalRow = async (
  client: NodeDataD1Client,
  generationId: string,
): Promise<StoredTerminalRow | null> => {
  const result = await client.prepare(`
SELECT
  brg.id,
  brg.status,
  brg.updated_at,
  brg.output_preview,
  brg.mode,
  brg.scenario_title,
  brg.language,
  brg.story_length,
  brg.ai_model,
  brg.headline,
  brg.winner,
  brg.prompt_tokens,
  brg.completion_tokens,
  brg.total_tokens,
  brg.cached_tokens,
  brg.reasoning_tokens,
  brg.extra_json,
  lo.r2_key
FROM battle_report_generations AS brg
LEFT JOIN large_objects AS lo
  ON lo.kind = '${OUTPUT_KIND}' AND lo.owner_ref_id = brg.id
WHERE brg.id = ?
LIMIT 1
  `.trim()).bind(generationId).all({ retry: 'safe-read' });
  return result.results[0] ?? null;
};

const logicalTerminalStatus = (
  row: StoredTerminalRow,
  extra: Record<string, unknown>,
): ArenaGenerationTerminalRecord['status'] | null => {
  const logicalStatus = stringOf(extra.generationTerminalStatus);
  if (
    logicalStatus === 'completed'
    || logicalStatus === 'failed'
    || logicalStatus === 'producer_lost'
    || logicalStatus === 'cancelled'
  ) return logicalStatus;
  if (row.status === 'completed' || row.status === 'failed') return row.status;
  return row.status === 'aborted' ? 'cancelled' : null;
};

const validateStoredTerminalIdentity = async (input: {
  row: StoredTerminalRow;
  generationRequestId: string;
  actorKey: string;
  payloadHash?: string;
}): Promise<Record<string, unknown>> => {
  const extra = parseExtra(input.row.extra_json);
  if (
    !extra
    || extra.generationRequestId !== input.generationRequestId
    || extra.generationOwnerHash !== await sha256(input.actorKey)
    || (input.payloadHash !== undefined && extra.generationPayloadHash !== input.payloadHash)
  ) throw new Error('ARENA_TERMINAL_CLAIM_CONFLICT');
  return extra;
};

const buildRoomSafeResult = (
  row: StoredTerminalRow,
  extra: Record<string, unknown>,
): Readonly<Record<string, unknown>> | null => {
  type RoomSafeCombatantCandidate = Readonly<{
    combatantIndex: number;
    combatantKey: string;
    displayName: string;
  }>;
  type RoomSafeImpact = Readonly<{
    impact?: string;
    currentStateSummary?: string;
  }>;

  const normalizeDisplayName = (value: unknown): string | null => {
    const text = stringOf(value);
    return text ? text.replace(/\s+/gu, ' ').toLocaleLowerCase() : null;
  };
  const render = parseBattleReportRenderSnapshotV1(extra.battleReportRenderSnapshotV1);
  const fallback = Array.isArray(extra.combatantsFallback)
    ? extra.combatantsFallback.slice(0, MAX_ARENA_TERMINAL_COMBATANTS)
    : [];
  const candidates = fallback.flatMap((value, fallbackIndex) => {
    const combatant = recordOf(value);
    const combatantKey = stringOf(combatant?.roomCombatantKey);
    const displayName = boundedString(combatant?.name, 300);
    const storedIndex = integerOf(combatant?.sortIndex);
    const combatantIndex = storedIndex !== null
      && storedIndex >= 0
      && storedIndex < fallback.length
      ? storedIndex
      : fallbackIndex;
    return combatantKey && /^(data-card|preset|host-local):.+$/u.test(combatantKey) && displayName
      ? [{ combatantIndex, combatantKey, displayName } satisfies RoomSafeCombatantCandidate]
      : [];
  });
  const countsByName = new Map<string, number>();
  for (const candidate of candidates) {
    const normalizedName = normalizeDisplayName(candidate.displayName);
    if (!normalizedName) continue;
    countsByName.set(normalizedName, (countsByName.get(normalizedName) ?? 0) + 1);
  }
  const uniqueByName = new Map(candidates.flatMap((candidate) => {
    const normalizedName = normalizeDisplayName(candidate.displayName);
    return normalizedName && countsByName.get(normalizedName) === 1
      ? [[normalizedName, candidate] as const]
      : [];
  }));
  const candidateByIndex = new Map<number, RoomSafeCombatantCandidate>();
  const duplicateCandidateIndexes = new Set<number>();
  for (const candidate of candidates) {
    if (duplicateCandidateIndexes.has(candidate.combatantIndex)) continue;
    if (candidateByIndex.has(candidate.combatantIndex)) {
      candidateByIndex.delete(candidate.combatantIndex);
      duplicateCandidateIndexes.add(candidate.combatantIndex);
      continue;
    }
    candidateByIndex.set(candidate.combatantIndex, candidate);
  }
  const characterGuidances = render?.characterGuidances?.flatMap((entry) => {
    const candidate = uniqueByName.get(normalizeDisplayName(entry.characterName) ?? '');
    return candidate ? [{
      combatantKey: candidate.combatantKey,
      displayName: candidate.displayName,
      guidance: entry.guidance,
    }] : [];
  });
  const reconciliation = recordOf(extra.localCardReconciliation);
  const impacts = reconciliation?.available !== false && Array.isArray(reconciliation?.impacts)
    ? reconciliation.impacts.slice(0, MAX_ARENA_TERMINAL_IMPACTS)
    : [];
  const impactByIndex = new Map<number, {
    fingerprint: string;
    detail: RoomSafeImpact;
  }>();
  const conflictedIndexes = new Set<number>();
  for (const value of impacts) {
    const impact = recordOf(value);
    const displayName = boundedString(impact?.characterName, 300);
    const impactText = boundedString(impact?.impact, 2_000);
    const currentStateSummary = boundedString(impact?.currentStateSummary, 2_000);
    if (!impact || (!impactText && !currentStateSummary)) continue;

    const explicitIndex = integerOf(impact.combatantIndex);
    const hasValidExplicitIndex = explicitIndex !== null
      && explicitIndex >= 0
      && explicitIndex < fallback.length;
    if (
      Object.prototype.hasOwnProperty.call(impact, 'combatantIndex')
      && !hasValidExplicitIndex
    ) continue;
    const candidate = hasValidExplicitIndex
      ? candidateByIndex.get(explicitIndex)
      : uniqueByName.get(normalizeDisplayName(displayName) ?? '');
    if (!candidate) continue;

    const detail: RoomSafeImpact = {
      ...(impactText ? { impact: impactText } : {}),
      ...(currentStateSummary ? { currentStateSummary } : {}),
    };
    const fingerprint = JSON.stringify(detail);
    if (conflictedIndexes.has(candidate.combatantIndex)) continue;
    const existing = impactByIndex.get(candidate.combatantIndex);
    if (!existing) {
      impactByIndex.set(candidate.combatantIndex, { fingerprint, detail });
    } else if (existing.fingerprint !== fingerprint) {
      impactByIndex.delete(candidate.combatantIndex);
      conflictedIndexes.add(candidate.combatantIndex);
    }
  }
  const combatantUpdates = candidates.flatMap((candidate) => {
    if (candidateByIndex.get(candidate.combatantIndex) !== candidate) return [];
    const detail = impactByIndex.get(candidate.combatantIndex)?.detail;
    return detail ? [{
      combatantKey: candidate.combatantKey,
      displayName: candidate.displayName,
      ...detail,
    }] : [];
  });
  const usage = {
    ...(numberOf(recordOf(extra.usageDetails)?.textTokens) === null ? {}
      : { textTokens: numberOf(recordOf(extra.usageDetails)?.textTokens)! }),
    ...(numberOf(row.prompt_tokens) === null ? {} : { promptTokens: numberOf(row.prompt_tokens)! }),
    ...(numberOf(row.completion_tokens) === null
      ? {} : { completionTokens: numberOf(row.completion_tokens)! }),
    ...(numberOf(row.total_tokens) === null ? {} : { totalTokens: numberOf(row.total_tokens)! }),
    ...(numberOf(row.cached_tokens) === null ? {} : { cachedTokens: numberOf(row.cached_tokens)! }),
    ...(numberOf(row.reasoning_tokens) === null
      ? {} : { reasoningTokens: numberOf(row.reasoning_tokens)! }),
  };
  const ai = {
    ...(boundedString(row['ai_model'], 256)
      ? { model: boundedString(row['ai_model'], 256)! }
      : {}),
    ...(Object.keys(usage).length > 0 ? { usage } : {}),
  };
  const report = {
    ...(boundedString(row.headline, 300) ? { headline: boundedString(row.headline, 300)! } : {}),
    ...(boundedString(row.winner, 300) ? { winner: boundedString(row.winner, 300)! } : {}),
  };
  const candidate = {
    version: 1,
    format: render?.reportFormat === 'web' ? 'stream-web' : 'stream-markdown',
    ...(render?.webPackage ? { webPackage: render.webPackage } : {}),
    ...(render?.reporterInfo ? { reporterInfo: render.reporterInfo } : {}),
    mode: row.mode,
    ...(boundedString(row.scenario_title, 300)
      ? { scenarioDisplayName: boundedString(row.scenario_title, 300)! } : {}),
    ...(render?.userGuidance !== undefined ? { sharedGuidance: render.userGuidance } : {}),
    ...(characterGuidances && characterGuidances.length > 0 ? { characterGuidances } : {}),
    ...(boundedString(row.language, 32) ? { language: boundedString(row.language, 32)! } : {}),
    ...(boundedString(row['story_length'], 32)
      ? { storyLength: boundedString(row['story_length'], 32)! }
      : {}),
    ...(render?.adjudicationResults ? { adjudicationResults: render.adjudicationResults } : {}),
    ...(render?.narrativeHistoryReadCount === undefined
      ? {} : { narrativeHistoryReadCount: render.narrativeHistoryReadCount }),
    ...(Object.keys(report).length > 0 ? { report } : {}),
    ...(Object.keys(ai).length > 0 ? { ai } : {}),
    ...(combatantUpdates.length > 0 ? { combatantUpdates } : {}),
  };
  const parsed = ArenaRoomGenerationResultSchema.safeParse(candidate);
  return parsed.success ? Object.freeze(parsed.data) : null;
};

const materializeStoredTerminal = async (input: {
  row: StoredTerminalRow;
  generationId: string;
  actorKey: string;
  objectStore?: ArenaGenerationObjectStore;
  requireFinalized: boolean;
}): Promise<ArenaGenerationTerminalRecord | null> => {
  const extra = parseExtra(input.row.extra_json);
  if (
    !extra
    || extra.generationOwnerHash !== await sha256(input.actorKey)
    || (input.requireFinalized && extra.finalizationCompleted !== true)
  ) return null;
  const status = logicalTerminalStatus(input.row, extra);
  const requestId = stringOf(extra.generationRequestId);
  if (!status || !requestId) return null;
  const partialOutput = status === 'failed' && extra.partialOutput === true
    && canArchivePartialOutput({ status, errorCode: stringOf(extra.errorCode) });
  const resultRef = status === 'completed' || partialOutput ? stringOf(extra.resultRef) : null;
  const r2Key = stringOf(input.row['r2_key']);
  let markdown = '';
  let contentAvailable = status !== 'completed' && !partialOutput;
  let contentUnavailableReason: 'not-archived' | 'not-found' | 'temporary' | undefined;
  let persistenceWarning = extra.persistenceWarning === ARENA_OUTPUT_NOT_ARCHIVED_WARNING
    ? ARENA_OUTPUT_NOT_ARCHIVED_WARNING
    : undefined;
  if (status === 'completed' || partialOutput) {
    if (!resultRef) {
      contentUnavailableReason = 'not-archived';
      persistenceWarning = ARENA_OUTPUT_NOT_ARCHIVED_WARNING;
    } else if (!r2Key) {
      contentUnavailableReason = 'not-found';
    } else if (!input.objectStore) {
      contentUnavailableReason = 'temporary';
    } else {
      try {
        const stored = await input.objectStore.getText(r2Key);
        if (stored.kind === 'found') {
          markdown = stored.text;
          contentAvailable = true;
        } else {
          contentUnavailableReason = 'not-found';
        }
      } catch {
        contentUnavailableReason = 'temporary';
      }
    }
  }
  return {
    generationId: input.generationId,
    generationRequestId: requestId,
    status,
    updatedAt: stringOf(input.row['updated_at']) ?? new Date(0).toISOString(),
    resultRef,
    markdown,
    reasoning: '',
    telemetry: {
      ...(boundedString(input.row['ai_model'], 256) ? { aiModel: boundedString(input.row['ai_model'], 256) } : {}),
      usage: normalizeUsage(extra.usageDetails) ?? normalizeUsage({
        promptTokens: input.row.prompt_tokens, completionTokens: input.row.completion_tokens,
        reasoningTokens: input.row.reasoning_tokens, totalTokens: input.row.total_tokens,
        cachedTokens: input.row.cached_tokens,
      }),
    },
    ...(extra.metadataTruncated === true && markdown.trim() ? { metadataTruncated: true } : {}),
    errorCode: stableErrorCodeOf(extra.finalizationFailureCode)
      ?? stableErrorCodeOf(extra.errorCode)
      ?? stableErrorCodeOf(extra.rejectionCode),
    payloadHash: stringOf(extra.generationPayloadHash),
    persistenceWarning,
    contentAvailable,
    contentUnavailableReason,
    roomSafeResult: status === 'completed' ? buildRoomSafeResult(input.row, extra) : null,
    ...(status === 'completed' && parseBattleReportRenderSnapshotV1(extra.battleReportRenderSnapshotV1)?.webPackage
      ? { webPackage: parseBattleReportRenderSnapshotV1(extra.battleReportRenderSnapshotV1)!.webPackage } : {}),
  };
};

const persistFallbackCombatants = async (input: {
  client: NodeDataD1Client;
  generationId: string;
  extra: Record<string, unknown>;
  createdAt: string;
}): Promise<void> => {
  const fallback = Array.isArray(input.extra.combatantsFallback)
    ? input.extra.combatantsFallback.slice(0, 32)
    : [];
  for (let index = 0; index < fallback.length; index += 1) {
    const combatant = recordOf(fallback[index]);
    if (!combatant) continue;
    const sortIndex = numberOf(combatant.sortIndex) ?? index;
    await input.client.prepare(`
INSERT INTO battle_report_generation_combatants (
  generation_id, sort_index, name, type, template_id, is_native, is_preset,
  team_id, character_guidance, data_card_id, data_card_updated_at,
  size_chars, size_bytes, created_at
)
SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?
WHERE NOT EXISTS (
  SELECT 1 FROM battle_report_generation_combatants
  WHERE generation_id = ? AND sort_index = ?
)
    `.trim()).bind(
      input.generationId,
      sortIndex,
      boundedString(combatant.name, 300) ?? `未知角色#${index + 1}`,
      boundedString(combatant.type, 64),
      boundedString(combatant.templateId, 256),
      booleanInt(combatant.isNative),
      booleanInt(combatant.isPreset),
      numberOf(combatant.teamId),
      boundedString(combatant.characterGuidance, 100),
      boundedString(combatant.dataCardId, 128),
      boundedString(combatant.dataCardUpdatedAt, 128),
      input.createdAt,
      input.generationId,
      sortIndex,
    ).run({ retry: 'none' });
  }
};

export const createNodeArenaGenerationFinalizationPorts = (
  options: NodeArenaGenerationPersistenceOptions,
): ArenaGenerationFinalizationPorts => {
  const now = options.now ?? (() => new Date());
  const ports: ArenaGenerationFinalizationPorts = {
    async storeOutput(input) {
      const client = options.getD1Client();
      if (!client || !options.objectStore) return { resultRef: null };
      const timestamp = now();
      const key = outputKey(input.generationId);
      const stored = await options.objectStore.put({
        key,
        body: input.markdown,
        contentType: input.contentType,
        signal: input.signal,
      });
      const id = `arena-output:${input.generationId}`;
      await client.prepare(`
INSERT INTO large_objects (
  id, kind, owner_ref_id, owner_user_id, r2_key, bytes, stored_bytes,
  sha256, content_type, content_encoding, created_at, updated_at
)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(kind, owner_ref_id) DO UPDATE SET
  owner_user_id = excluded.owner_user_id,
  r2_key = excluded.r2_key,
  bytes = excluded.bytes,
  stored_bytes = excluded.stored_bytes,
  content_type = excluded.content_type,
  content_encoding = excluded.content_encoding,
  updated_at = excluded.updated_at
      `.trim()).bind(
        id,
        OUTPUT_KIND,
        input.generationId,
        actorUserId(input.actorKey),
        key,
        stored.bytes,
        stored.storedBytes,
        null,
        input.contentType,
        stored.contentEncoding,
        timestamp.toISOString(),
        timestamp.toISOString(),
      ).run({ retry: 'none' });
      return { resultRef: `r2:${key}` };
    },

    async claimTerminal(input) {
      const client = options.getD1Client();
      if (!client) throw new Error('ARENA_D1_UNAVAILABLE');
      const endedAt = now();
      const serverContext = recordOf(input.payload.__arenaServerContextV1);
      const auditContext = generationAuditContext(serverContext);
      const startedAtIso = stringOf(serverContext?.startedAt) ?? endedAt.toISOString();
      const startedAtMs = Date.parse(startedAtIso);
      const durationMs = Number.isFinite(startedAtMs)
        ? Math.max(0, endedAt.getTime() - startedAtMs)
        : 0;
      const report = terminalReport(input);
      const officialReport = recordOf(report?.officialReport);
      const customProvider = recordOf(input.payload.customProvider);
      const pvp = recordOf(serverContext?.trustedPvpContext);
      const usage = recordOf(input.telemetry.usage);
      const extraJson = await buildExtraJson(input);
      const terminalMarkdown = input.status === 'completed' || canArchivePartialOutput(input) ? input.markdown : '';
      const markdownBytes = new TextEncoder().encode(terminalMarkdown).byteLength;
      let inserted: Awaited<ReturnType<ReturnType<NodeDataD1Client['prepare']>['run']>>;
      try {
        inserted = await client.prepare(`
INSERT OR IGNORE INTO battle_report_generations (
  id, started_at, ended_at, duration_ms, status, generation_mode, endpoint,
  ip_anonymized, mode, user_id, scenario_title, scenario_data_card_id,
  scenario_data_card_updated_at, language, story_length, pvp_room_id,
  pvp_match_id, pvp_round_id, read_arena_history, arena_history_read_limit,
  write_arena_history, read_current_state, write_current_state, combatant_count,
  has_scenario, has_user_guidance, has_adjudication_events, has_teams,
  custom_provider_id, custom_model_id, ai_provider_name, ai_provider_type,
  ai_model, headline, winner, output_chars, output_bytes, prompt_tokens,
  completion_tokens, total_tokens, cached_tokens, reasoning_tokens,
  user_guidance_preview, output_preview, extra_json, created_at, updated_at
)
VALUES (
  ?, ?, ?, ?, ?, ?, ?,
  ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
  ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
)
      `.trim()).bind(
        input.generationId,
        startedAtIso,
        endedAt.toISOString(),
        durationMs,
        terminalStatus(input.status),
        auditContext.generationMode,
        auditContext.endpoint,
        boundedString(serverContext?.ipAnonymized, 128),
        boundedString(input.payload.mode, 64) ?? 'classic',
        actorUserId(input.actorKey),
        boundedString(input.payload.scenarioTitle, 300)
          ?? boundedString(recordOf(input.payload.scenario)?.title, 300),
        boundedString(input.payload.scenarioSourceDataCardId, 128),
        boundedString(input.payload.scenarioSourceDataCardUpdatedAt, 128),
        boundedString(input.payload.language, 32),
        boundedString(input.payload.customStoryLength, 32)
          ?? boundedString(input.payload.storyLength, 32),
        boundedString(pvp?.roomId, 128),
        boundedString(pvp?.matchId, 128),
        boundedString(pvp?.roundId, 128),
        booleanInt(input.payload.readArenaHistory),
        numberOf(input.payload.arenaHistoryReadLimit),
        booleanInt(input.payload.writeArenaHistory),
        booleanInt(input.payload.readCurrentState),
        booleanInt(input.payload.writeCurrentState),
        Array.isArray(input.payload.combatants)
          ? Math.min(input.payload.combatants.length, MAX_ARENA_TERMINAL_COMBATANTS)
          : null,
        input.payload.scenario ? 1 : 0,
        stringOf(input.payload.userGuidance) ? 1 : 0,
        Array.isArray(input.payload.adjudicationEvents) && input.payload.adjudicationEvents.length > 0 ? 1 : 0,
        recordOf(input.payload.teams) && Object.keys(recordOf(input.payload.teams)!).length > 0 ? 1 : 0,
        boundedString(customProvider?.providerId, 256),
        boundedString(customProvider?.modelId, 256),
        boundedString(input.telemetry.providerName, 128),
        boundedString(input.telemetry.providerType, 64),
        boundedString(input.telemetry.model, 256),
        boundedString(report?.headline, 300) ?? (isWebArenaOutputContract(input.metadata.outputContract) ? null : headlineFromMarkdown(terminalMarkdown)),
        boundedString(report?.winner, 300)
          ?? boundedString(officialReport?.winner, 300)
          ?? (isWebArenaOutputContract(input.metadata.outputContract) ? null : winnerFromMarkdown(terminalMarkdown)),
        terminalMarkdown.length,
        markdownBytes,
        numberOf(usage?.promptTokens),
        numberOf(usage?.completionTokens),
        numberOf(usage?.totalTokens),
        numberOf(usage?.cachedTokens),
        numberOf(usage?.reasoningTokens),
        boundedString(input.payload.userGuidance, MAX_GLOBAL_GUIDANCE_LENGTH),
        null,
        JSON.stringify(extraJson),
        endedAt.toISOString(),
        endedAt.toISOString(),
        ).run({ retry: 'none' });
      } catch (error) {
        // A transport timeout can happen after D1 committed the INSERT. Reconcile the
        // authority row before surfacing failure so Redis cannot contradict D1.
        try {
          const stored = await readStoredClaim(client, input);
          return {
            kind: 'existing',
            resultRef: stored.resultRef,
            finalized: stored.finalized,
          };
        } catch {
          throw error;
        }
      }
      const created = (numberOf(inserted.meta.changes) ?? 0) > 0;
      if (created) {
        return { kind: 'created', resultRef: input.resultRef, finalized: false };
      }
      const stored = await readStoredClaim(client, input);
      return {
        kind: 'existing',
        resultRef: stored.resultRef,
        finalized: stored.finalized,
      };
    },

    async completeTerminal(input) {
      const client = options.getD1Client();
      if (!client) throw new Error('ARENA_D1_UNAVAILABLE');
      const completedAt = now().toISOString();
      const result = await client.prepare(`
UPDATE battle_report_generations
SET status = ?, ended_at = ?,
  extra_json = json_set(
    extra_json,
    '$.generationTerminalStatus', ?,
    '$.finalizationCompleted', json('true')
  ),
  updated_at = ?
WHERE id = ?
  AND json_extract(extra_json, '$.generationRequestId') = ?
  AND json_extract(extra_json, '$.generationOwnerHash') = ?
  AND json_extract(extra_json, '$.generationPayloadHash') = ?
  AND json_extract(extra_json, '$.generationTerminalStatus') = ?
  AND COALESCE(json_extract(extra_json, '$.finalizationCompleted'), 0) != 1
      `.trim()).bind(
        terminalStatus(input.status),
        completedAt,
        input.status,
        completedAt,
        input.generationId,
        input.generationRequestId,
        await sha256(input.actorKey),
        input.payloadHash,
        input.status,
      ).run({ retry: 'none' });
      if ((numberOf(result.meta.changes) ?? 0) !== 1) {
        const stored = await readStoredClaim(client, input);
        if (!stored.finalized || stored.status !== input.status) {
          throw new Error('ARENA_TERMINAL_COMPLETION_PENDING');
        }
      }
    },

    async failTerminal(input) {
      const client = options.getD1Client();
      if (!client) throw new Error('ARENA_D1_UNAVAILABLE');
      const failedAt = now().toISOString();
      const result = await client.prepare(`
UPDATE battle_report_generations
SET status = 'failed', ended_at = ?,
  extra_json = json_set(
    COALESCE(extra_json, '{}'),
    '$.generationTerminalStatus', 'failed',
    '$.finalizationCompleted', json('true'),
    '$.finalizationFailureCode', ?
  ),
  updated_at = ?
WHERE id = ?
  AND json_extract(extra_json, '$.generationRequestId') = ?
  AND json_extract(extra_json, '$.generationOwnerHash') = ?
  AND json_extract(extra_json, '$.generationPayloadHash') = ?
  AND json_extract(extra_json, '$.generationTerminalStatus') = ?
  AND COALESCE(json_extract(extra_json, '$.finalizationCompleted'), 0) != 1
      `.trim()).bind(
        failedAt,
        input.failureCode.slice(0, 80),
        failedAt,
        input.generationId,
        input.generationRequestId,
        await sha256(input.actorKey),
        input.payloadHash,
        input.status,
      ).run({ retry: 'none' });
      if ((numberOf(result.meta.changes) ?? 0) !== 1) {
        const stored = await readStoredClaim(client, input);
        if (!stored.finalized || stored.status !== 'failed') {
          throw new Error('ARENA_TERMINAL_FAILURE_PENDING');
        }
      }
    },

    async persistParticipants(input: ArenaTerminalEffectInput) {
      if (input.idempotencyKey !== buildArenaTerminalEffectIdempotencyKey(input.generationId, 'participants')) {
        throw new Error('ARENA_PARTICIPANTS_IDEMPOTENCY_KEY_INVALID');
      }
      const evidence = extractArenaMultiplayerParticipation(input.payload.multiplayerGenerationSnapshot, input.actorKey);
      if (!evidence) return;
      const client = options.getD1Client();
      if (!client) throw new Error('ARENA_D1_UNAVAILABLE');
      await persistArenaGenerationParticipants(client, input.generationId, evidence);
    },

    async persistCombatants(input: ArenaTerminalEffectInput) {
      if (
        input.idempotencyKey
        !== buildArenaTerminalEffectIdempotencyKey(input.generationId, 'combatants')
      ) {
        throw new Error('ARENA_COMBATANTS_IDEMPOTENCY_KEY_INVALID');
      }
      const client = options.getD1Client();
      if (!client || !Array.isArray(input.payload.combatants)) return;
      const createdAt = now().toISOString();
      const combatants = input.payload.combatants.slice(0, MAX_ARENA_TERMINAL_COMBATANTS);
      for (let index = 0; index < combatants.length; index += 1) {
        const combatant = recordOf(combatants[index]);
        const data = recordOf(combatant?.data);
        const serialized = data ? JSON.stringify(data) : '';
        const name = boundedString(data?.codename, 300)
          ?? boundedString(data?.name, 300)
          ?? `未知角色#${index + 1}`;
        await client.prepare(`
INSERT INTO battle_report_generation_combatants (
  generation_id, sort_index, name, type, template_id, is_native, is_preset,
  team_id, character_guidance, data_card_id, data_card_updated_at,
  size_chars, size_bytes, created_at
)
SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
WHERE NOT EXISTS (
  SELECT 1 FROM battle_report_generation_combatants
  WHERE generation_id = ? AND sort_index = ?
)
        `.trim()).bind(
          input.generationId,
          index,
          name,
          boundedString(combatant?.type, 64),
          boundedString(combatant?.filename, 256) ?? boundedString(data?.templateId, 256),
          booleanInt(combatant?.isNative),
          booleanInt(combatant?.isPreset),
          numberOf(combatant?.teamId),
          boundedString(combatant?.characterGuidance, 100),
          boundedString(combatant?.sourceDataCardId, 128),
          boundedString(combatant?.sourceDataCardUpdatedAt, 128),
          serialized ? serialized.length : null,
          serialized ? new TextEncoder().encode(serialized).byteLength : null,
          createdAt,
          input.generationId,
          index,
        ).run({ retry: 'none' });
      }
    },

    async applyStoryImpacts(_input: ArenaTerminalEffectInput) {
      // Local-card reconciliation authority is frozen into the existing battle
      // report extra_json during claimTerminal. The cards themselves stay local.
    },

    async settleRatings(input) {
      await options.settleRatings?.({
        generationId: input.generationId,
        idempotencyKey: input.idempotencyKey,
      });
    },

    async readRanking(input) {
      return options.readRanking?.(input.generationId) ?? null;
    },
  };
  return Object.freeze(ports);
};

export const createNodeArenaGenerationTerminalStore = (
  options: Pick<
    NodeArenaGenerationPersistenceOptions,
    'getD1Client' | 'objectStore' | 'settleRatings'
  >,
): ArenaGenerationTerminalStore => Object.freeze({
  async inspectOwnedFinalization(input: {
    generationId: string;
    actorKey: string;
  }) {
    const client = options.getD1Client();
    if (!client) throw new Error('ARENA_D1_UNAVAILABLE');
    const row = await readStoredTerminalRow(client, input.generationId);
    if (!row) return { kind: 'not-found' as const };
    const extra = parseExtra(row.extra_json);
    if (!extra || extra.generationOwnerHash !== await sha256(input.actorKey)) {
      return { kind: 'not-found' as const };
    }
    if (extra.finalizationCompleted !== true) {
      return {
        kind: 'pending' as const,
        payloadHash: stringOf(extra.generationPayloadHash),
      };
    }
    const terminal = await materializeStoredTerminal({
      row,
      generationId: input.generationId,
      actorKey: input.actorKey,
      objectStore: options.objectStore,
      requireFinalized: true,
    });
    return terminal
      ? { kind: 'terminal' as const, terminal }
      : { kind: 'pending' as const, payloadHash: stringOf(extra.generationPayloadHash) };
  },

  async readOwnedTerminal(input: {
    generationId: string;
    actorKey: string;
  }): Promise<ArenaGenerationTerminalRecord | null> {
    const client = options.getD1Client();
    if (!client) return null;
    const row = await readStoredTerminalRow(client, input.generationId);
    return row ? materializeStoredTerminal({
      row,
      generationId: input.generationId,
      actorKey: input.actorKey,
      objectStore: options.objectStore,
      requireFinalized: true,
    }) : null;
  },

  async reconcileExpiredLease(input: {
    generationId: string;
    generationRequestId: string;
    actorKey: string;
    payloadHash: string;
    mode: string | null;
    updatedAt: string;
    code: string;
    multiplayerParticipation?: ArenaMultiplayerParticipation;
  }): Promise<ArenaGenerationTerminalRecord> {
    const client = options.getD1Client();
    if (!client) throw new Error('ARENA_D1_UNAVAILABLE');
    const existing = await readStoredTerminalRow(client, input.generationId);
    if (existing) {
      const extra = await validateStoredTerminalIdentity({
        row: existing,
        generationRequestId: input.generationRequestId,
        actorKey: input.actorKey,
        payloadHash: input.payloadHash,
      });
      const status = logicalTerminalStatus(existing, extra);
      if (!status) throw new Error('ARENA_TERMINAL_STATUS_INVALID');
      if (extra.finalizationCompleted !== true) {
        await persistArenaGenerationParticipants(
          client,
          input.generationId,
          extra.arenaMultiplayer ?? input.multiplayerParticipation,
        );
        await persistFallbackCombatants({
          client,
          generationId: input.generationId,
          extra,
          createdAt: input.updatedAt,
        });
        const packageReportOnly = Boolean(parseBattleReportRenderSnapshotV1(extra.battleReportRenderSnapshotV1)?.webPackage)
          && !hasArenaWebPackageReport({ headline: existing.headline, winner: existing.winner });
        if (status === 'completed' && !packageReportOnly) {
          await options.settleRatings?.({
            generationId: input.generationId,
            idempotencyKey: buildArenaTerminalEffectIdempotencyKey(
              input.generationId,
              'ratings',
            ),
          });
        }
        await client.prepare(`
UPDATE battle_report_generations
SET status = ?, ended_at = ?,
  extra_json = json_set(extra_json, '$.finalizationCompleted', json('true')),
  updated_at = ?
WHERE id = ?
  AND json_extract(extra_json, '$.generationRequestId') = ?
  AND json_extract(extra_json, '$.generationOwnerHash') = ?
  AND json_extract(extra_json, '$.generationPayloadHash') = ?
  AND json_extract(extra_json, '$.generationTerminalStatus') = ?
  AND COALESCE(json_extract(extra_json, '$.finalizationCompleted'), 0) != 1
        `.trim()).bind(
          terminalStatus(status),
          input.updatedAt,
          input.updatedAt,
          input.generationId,
          input.generationRequestId,
          await sha256(input.actorKey),
          input.payloadHash,
          status,
        ).run({ retry: 'none' });
      }
      const finalized = await readStoredTerminalRow(client, input.generationId);
      const terminal = finalized ? await materializeStoredTerminal({
        row: finalized,
        generationId: input.generationId,
        actorKey: input.actorKey,
        objectStore: options.objectStore,
        requireFinalized: true,
      }) : null;
      if (!terminal) throw new Error('ARENA_TERMINAL_RECONCILIATION_PENDING');
      return terminal;
    }
    const extra = {
      arenaMultiplayer: input.multiplayerParticipation,
      generationRequestId: input.generationRequestId,
      generationOwnerHash: await sha256(input.actorKey),
      generationPayloadHash: input.payloadHash,
      generationTerminalStatus: 'producer_lost',
      finalizationCompleted: false,
      errorCode: input.code,
      resultRef: null,
    };
    await client.prepare(`
INSERT OR IGNORE INTO battle_report_generations (
  id, started_at, ended_at, duration_ms, status, generation_mode, endpoint,
  mode, user_id, output_chars, output_bytes, extra_json, created_at, updated_at
)
VALUES (?, ?, ?, 0, 'failed', 'stream', 'api/arena/generate-stream',
  ?, ?, 0, 0, ?, ?, ?)
    `.trim()).bind(
      input.generationId,
      input.updatedAt,
      input.updatedAt,
      input.mode ?? 'classic',
      actorUserId(input.actorKey),
      JSON.stringify(extra),
      input.updatedAt,
      input.updatedAt,
    ).run({ retry: 'none' });
    const row = await readStoredTerminalRow(client, input.generationId);
    const storedExtra = parseExtra(row?.extra_json);
    if (
      !row
      || storedExtra?.generationRequestId !== input.generationRequestId
      || storedExtra?.generationOwnerHash !== extra.generationOwnerHash
      || storedExtra?.generationPayloadHash !== input.payloadHash
      || storedExtra?.generationTerminalStatus !== 'producer_lost'
    ) throw new Error('ARENA_PRODUCER_LOST_TERMINAL_CONFLICT');
    await persistArenaGenerationParticipants(client, input.generationId, storedExtra.arenaMultiplayer);
    await client.prepare(`UPDATE battle_report_generations
SET extra_json = json_set(extra_json, '$.finalizationCompleted', json('true')) WHERE id = ?`)
      .bind(input.generationId).run({ retry: 'none' });
    return {
      generationId: input.generationId,
      generationRequestId: input.generationRequestId,
      status: 'producer_lost',
      updatedAt: stringOf(row['updated_at']) ?? input.updatedAt,
      resultRef: null,
      markdown: '',
      reasoning: '',
      errorCode: stableErrorCodeOf(input.code),
      payloadHash: input.payloadHash,
      contentAvailable: true,
    };
  },
});

export type OwnedNodeArenaGenerationReconciliationResult =
  | Readonly<{
    kind: 'found';
    reconciliation: Record<string, unknown>;
  }>
  | Readonly<{
    kind: 'not-found';
    reason: 'row_missing' | 'owner_mismatch';
  }>
  | Readonly<{
    kind: 'unavailable';
    reason: 'generation_not_completed' | 'finalization_pending' | 'manifest_missing';
  }>;

export const readOwnedNodeArenaGenerationReconciliation = async (input: {
  client: NodeDataD1Client;
  generationId: string;
  actorKey: string;
}): Promise<OwnedNodeArenaGenerationReconciliationResult> => {
  const stored = await input.client.prepare(`
SELECT status, extra_json
FROM battle_report_generations
WHERE id = ?
LIMIT 1
  `.trim()).bind(input.generationId).all({ retry: 'safe-read' });
  const row = stored.results[0];
  if (!row) return { kind: 'not-found', reason: 'row_missing' };
  const extra = parseExtra(row['extra_json']);
  if (!extra || extra.generationOwnerHash !== await sha256(input.actorKey)) {
    return { kind: 'not-found', reason: 'owner_mismatch' };
  }
  if (row.status !== 'completed') {
    return { kind: 'unavailable', reason: 'generation_not_completed' };
  }
  if (extra.finalizationCompleted !== true) {
    return { kind: 'unavailable', reason: 'finalization_pending' };
  }
  const reconciliation = recordOf(extra.localCardReconciliation);
  const roster = Array.isArray(extra.combatantsFallback)
    ? extra.combatantsFallback.slice(0, MAX_ARENA_TERMINAL_COMBATANTS)
    : [];
  return reconciliation
    ? { kind: 'found', reconciliation: { ...reconciliation, roster } }
    : { kind: 'unavailable', reason: 'manifest_missing' };
};

export type OwnedNodeArenaGenerationProvenanceResult =
  | Readonly<{
    kind: 'found';
    provenance: Readonly<{
      customProviderId: string | null;
      customModelId: string | null;
      aiProviderName: string;
      aiProviderType: 'openai' | 'google' | 'deepseek';
      aiModel: string;
    }>;
  }>
  | Readonly<{
    kind: 'not-found';
    reason: 'row_missing' | 'owner_mismatch';
  }>
  | Readonly<{
    kind: 'unavailable';
    reason: 'generation_not_completed' | 'finalization_pending' | 'provenance_missing';
  }>;

export const readOwnedNodeArenaGenerationProvenance = async (input: {
  client: NodeDataD1Client;
  generationId: string;
  actorKey: string;
}): Promise<OwnedNodeArenaGenerationProvenanceResult> => {
  const stored = await input.client.prepare(`
SELECT
  status,
  custom_provider_id,
  custom_model_id,
  ai_provider_name,
  ai_provider_type,
  ai_model,
  extra_json
FROM battle_report_generations
WHERE id = ?
LIMIT 1
  `.trim()).bind(input.generationId).all({ retry: 'safe-read' });
  const row = stored.results[0];
  if (!row) return { kind: 'not-found', reason: 'row_missing' };
  const extra = parseExtra(row.extra_json);
  if (!extra || extra.generationOwnerHash !== await sha256(input.actorKey)) {
    return { kind: 'not-found', reason: 'owner_mismatch' };
  }
  if (row.status !== 'completed') {
    return { kind: 'unavailable', reason: 'generation_not_completed' };
  }
  if (extra.finalizationCompleted !== true) {
    return { kind: 'unavailable', reason: 'finalization_pending' };
  }
  const aiProviderName = stringOf(row['ai_provider_name']);
  const aiProviderType = stringOf(row['ai_provider_type']);
  const aiModel = stringOf(row['ai_model']);
  if (
    !aiProviderName
    || !aiModel
    || !['openai', 'google', 'deepseek'].includes(aiProviderType ?? '')
  ) {
    return { kind: 'unavailable', reason: 'provenance_missing' };
  }
  return {
    kind: 'found',
    provenance: {
      customProviderId: stringOf(row['custom_provider_id']),
      customModelId: stringOf(row['custom_model_id']),
      aiProviderName,
      aiProviderType: aiProviderType as 'openai' | 'google' | 'deepseek',
      aiModel,
    },
  };
};
