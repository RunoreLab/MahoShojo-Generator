import { randomUUID } from 'node:crypto';
import { createClient } from 'redis';

import { RedisRuntime } from '../src/redis/runtime';

const redisUrl = process.env.REDIS_URL?.trim();
if (!redisUrl) throw new Error('ARENA Redis verifier 需要 REDIS_URL');

const token = randomUUID();
const generationId = `generation-${token}`;
const generationRequestId = `request-${token}`;
const actorKey = `anonymous:${token}`;
const producerToken = `producer-${token}`;
const preparationSeed = '11'.repeat(32);
const preparationVersion = 'arena-runtime-v1';
const now = '2026-08-25T04:00:00.000Z';
const leaseExpiresAt = '2026-08-25T04:01:00.000Z';
const originalConsoleError = console.error;
let blockingPoolErrorObserved = false;
console.error = (...args: unknown[]) => {
  if (args[0] === '[hono][redis] generation 阻塞读连接异常') {
    blockingPoolErrorObserved = true;
  }
  originalConsoleError(...args);
};
const redis = new RedisRuntime(redisUrl, true);
const redisWriter = new RedisRuntime(redisUrl, true);
const cleanup = createClient({ url: redisUrl });

const withDeadline = <T>(promise: Promise<T>, deadlineMs: number, errorCode: string): Promise<T> => (
  new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(errorCode)), deadlineMs);
    void promise.then(
      (value) => {
        clearTimeout(timeout);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timeout);
        reject(error);
      },
    );
  })
);

try {
  await redis.connect();
  await redisWriter.connect();
  await cleanup.connect();
  const store = redis.getGenerationReplayStore();
  const writerStore = redisWriter.getGenerationReplayStore();
  const created = await store.reserve({
    actorKey,
    generationRequestId,
    generationId,
    payloadHash: 'payload-a',
    preparationSeed,
    preparationVersion,
    producerToken,
    now,
    leaseExpiresAt,
  });
  const reused = await store.reserve({
    actorKey,
    generationRequestId,
    generationId: `unused-${token}`,
    payloadHash: 'payload-a',
    producerToken: `unused-producer-${token}`,
    now,
    leaseExpiresAt,
  });
  const conflict = await store.reserve({
    actorKey,
    generationRequestId,
    generationId: `conflict-${token}`,
    payloadHash: 'payload-b',
    producerToken: `conflict-producer-${token}`,
    now,
    leaseExpiresAt,
  });
  if (
    created.kind !== 'created'
    || created.preparationSeed !== preparationSeed
    || created.preparationVersion !== preparationVersion
    || reused.kind !== 'reused'
    || reused.preparationSeed !== preparationSeed
    || reused.preparationVersion !== preparationVersion
    || conflict.kind !== 'conflict'
  ) {
    throw new Error('ARENA_REDIS_RESERVATION_CONTRACT_FAILED');
  }

  await store.markRunning({ generationId, producerToken, now, leaseExpiresAt });
  const staleAppend = await store.appendEvents({
    generationId,
    producerToken: `stale-${token}`,
    events: [{ type: 'markdown', data: { chunk: 'must-not-write' } }],
    now,
  });
  if (staleAppend.owned || staleAppend.events.length !== 0) {
    throw new Error('ARENA_REDIS_FENCING_CONTRACT_FAILED');
  }
  const appended = await store.appendEvents({
    generationId,
    producerToken,
    events: [
      { type: 'markdown', data: { chunk: 'A' } },
      { type: 'reasoning', data: { chunk: 'R' } },
    ],
    now,
  });
  if (appended.events.length !== 2 || !appended.events.every((event) => event.id)) {
    throw new Error('ARENA_REDIS_APPEND_CONTRACT_FAILED');
  }
  await store.writeSnapshot({
    generationId,
    producerToken,
    now,
    snapshot: {
      status: 'running',
      markdown: 'A',
      reasoning: 'R',
      lastEventId: appended.events.at(-1)?.id ?? null,
      updatedAt: now,
    },
  });
  const replay = await store.readAfter({
    generationId,
    after: appended.events[0]?.id ?? null,
    blockMs: 10,
  });
  if (replay.kind !== 'events' || replay.events.length !== 1) {
    throw new Error('ARENA_REDIS_REPLAY_CONTRACT_FAILED');
  }
  const isolationCursor = appended.events.at(-1)?.id;
  if (!isolationCursor) throw new Error('ARENA_REDIS_ISOLATION_CURSOR_MISSING');
  const isolationRead = store.readAfter({
    generationId,
    after: isolationCursor,
    blockMs: 1_000,
  });
  let isolationReadSettled = false;
  void isolationRead.then(
    () => {
      isolationReadSettled = true;
    },
    () => {
      isolationReadSettled = true;
    },
  );
  await new Promise<void>((resolve) => setTimeout(resolve, 25));
  if (isolationReadSettled) {
    throw new Error('ARENA_REDIS_SAME_RUNTIME_READ_NOT_BLOCKING');
  }
  const isolationAppend = await withDeadline(store.appendEvents({
    generationId,
    producerToken,
    events: [{ type: 'markdown', data: { chunk: 'same-runtime' } }],
    now,
  }), 500, 'ARENA_REDIS_SAME_RUNTIME_APPEND_TIMEOUT');
  const isolationEventId = isolationAppend.events[0]?.id;
  if (!isolationAppend.owned || !isolationEventId) {
    throw new Error('ARENA_REDIS_SAME_RUNTIME_APPEND_FAILED');
  }
  const isolationReplay = await withDeadline(
    isolationRead,
    500,
    'ARENA_REDIS_SAME_RUNTIME_READ_WAKE_TIMEOUT',
  );
  if (
    isolationReplay.kind !== 'events'
    || isolationReplay.events[0]?.id !== isolationEventId
  ) {
    throw new Error('ARENA_REDIS_SAME_RUNTIME_READ_WRITE_ISOLATION_FAILED');
  }
  const rankingAppend = await store.appendEvents({
    generationId,
    producerToken,
    events: [{
      type: 'ranking',
      data: {
        success: true,
        generationId,
        state: 'ready',
        snapshot: { status: 'completed', combatantCount: 5 },
        participants: [],
      },
    }],
    now,
  });
  const rankingEventId = rankingAppend.events[0]?.id;
  const rankingEvent = rankingEventId
    ? await store.readEvent({ generationId, eventId: rankingEventId })
    : null;
  const rankingData = rankingEvent?.data as { participants?: unknown } | undefined;
  if (!Array.isArray(rankingData?.participants) || rankingData.participants.length !== 0) {
    throw new Error('ARENA_REDIS_RANKING_ARRAY_ROUND_TRIP_FAILED');
  }
  const trimEvents = Array.from({ length: 2_050 }, (_, index) => ({
    type: 'markdown',
    data: { chunk: String(index % 10) },
  }));
  const trimRace = store.readAfter({
    generationId,
    after: rankingEventId ?? null,
    blockMs: 1_000,
  });
  await new Promise<void>((resolve) => setTimeout(resolve, 25));
  await writerStore.appendEvents({ generationId, producerToken, events: trimEvents, now });
  if ((await trimRace).kind !== 'window-lost') {
    throw new Error('ARENA_REDIS_BLOCKING_TRIM_RACE_CONTRACT_FAILED');
  }
  const eventsKey = `mahoshojo:gen:v1:${generationId}:events`;
  if (await cleanup.xLen(eventsKey) !== 2_048) {
    throw new Error('ARENA_REDIS_EXACT_TRIM_CONTRACT_FAILED');
  }
  const trimmed = await store.readAfter({
    generationId,
    after: appended.events[0]?.id ?? null,
    blockMs: 10,
  });
  if (trimmed.kind !== 'window-lost') {
    throw new Error('ARENA_REDIS_TRIM_WINDOW_CONTRACT_FAILED');
  }
  await cleanup.unlink(eventsKey);
  const missing = await store.readAfter({
    generationId,
    after: rankingEventId ?? null,
    blockMs: 10,
  });
  if (missing.kind !== 'stream-missing') {
    throw new Error('ARENA_REDIS_STREAM_MISSING_CONTRACT_FAILED');
  }
  await new Promise<void>((resolve) => setTimeout(resolve, 3_500));
  if (blockingPoolErrorObserved) {
    throw new Error('ARENA_REDIS_BLOCKING_POOL_IDLE_ERROR');
  }
  const blockingPoolPing = await redis.ping();
  if (!blockingPoolPing || !redis.getStatus().ready) {
    throw new Error('ARENA_REDIS_BLOCKING_POOL_IDLE_UNHEALTHY');
  }
  const hidden = await store.readState({ generationId, actorKey: 'anonymous:other' });
  if (hidden !== null) throw new Error('ARENA_REDIS_OWNER_SCOPE_FAILED');
  const cancel = await store.requestCancel({
    generationId,
    actorKey,
    reason: 'content_policy',
    now,
  });
  const heartbeat = await store.heartbeat({ generationId, producerToken, now, leaseExpiresAt });
  if (
    cancel.kind !== 'accepted'
    || cancel.cancelReason !== 'content_policy'
    || !heartbeat.owned
    || !heartbeat.cancelRequested
    || heartbeat.cancelReason !== 'content_policy'
  ) {
    throw new Error('ARENA_REDIS_CANCEL_CONTRACT_FAILED');
  }
  const finalizationClaim = await store.claimFinalization({
    generationId,
    producerToken,
    now,
    leaseExpiresAt,
  });
  if (
    finalizationClaim.kind !== 'cancelled'
    || finalizationClaim.cancelReason !== 'content_policy'
  ) {
    throw new Error('ARENA_REDIS_CANCEL_FINALIZATION_ORDER_FAILED');
  }
  const terminal = await store.markTerminal({
    generationId,
    producerToken,
    terminal: { status: 'cancelled', code: 'CONTENT_POLICY_CANCELLED' },
    terminalEvent: {
      type: 'done',
      data: { ok: false, status: 'cancelled', code: 'CONTENT_POLICY_CANCELLED' },
    },
    clearTerminalSnapshot: true,
    now,
  });
  const duplicateTerminal = await store.markTerminal({
    generationId,
    producerToken,
    terminal: { status: 'completed' },
    terminalEvent: { type: 'done', data: { ok: true, status: 'completed' } },
    clearTerminalSnapshot: true,
    now,
  });
  if (!terminal.applied || duplicateTerminal.applied) {
    throw new Error('ARENA_REDIS_TERMINAL_CAS_FAILED');
  }
  const state = await store.readState({ generationId, actorKey });
  if (
    state?.status !== 'cancelled'
    || state.snapshot !== null
    || state.lastEventId !== terminal.event?.id
    || state.preparationSeed !== preparationSeed
    || state.preparationVersion !== preparationVersion
  ) {
    throw new Error('ARENA_REDIS_STATE_CONTRACT_FAILED');
  }
  const terminalStateTtl = await cleanup.pTTL(`mahoshojo:gen:v1:${generationId}:state`);
  if (terminalStateTtl <= 0 || terminalStateTtl > 2_700_000) {
    throw new Error('ARENA_REDIS_TERMINAL_TTL_CONTRACT_FAILED');
  }

  const orphanGenerationId = `generation-orphan-${token}`;
  const orphanProducerToken = `producer-orphan-${token}`;
  await store.reserve({
    actorKey,
    generationRequestId: `request-orphan-${token}`,
    generationId: orphanGenerationId,
    payloadHash: 'payload-orphan',
    producerToken: orphanProducerToken,
    mode: 'scenario',
    now,
    leaseExpiresAt,
  });
  await store.markRunning({
    generationId: orphanGenerationId,
    producerToken: orphanProducerToken,
    now,
    leaseExpiresAt,
  });
  const expiredHeartbeat = await store.heartbeat({
    generationId: orphanGenerationId,
    producerToken: orphanProducerToken,
    now: '2026-08-25T04:02:00.000Z',
    leaseExpiresAt: '2026-08-25T04:03:00.000Z',
  });
  const expiredAppend = await store.appendEvents({
    generationId: orphanGenerationId,
    producerToken: orphanProducerToken,
    events: [{ type: 'markdown', data: { chunk: 'stale' } }],
    now: '2026-08-25T04:02:00.000Z',
  });
  if (expiredHeartbeat.owned || expiredAppend.owned) {
    throw new Error('ARENA_REDIS_EXPIRED_PRODUCER_FENCING_FAILED');
  }
  const reaper = await store.claimLeaseExpiry({
    generationId: orphanGenerationId,
    actorKey,
    reaperToken: `reaper-${token}`,
    now: '2026-08-25T04:02:00.000Z',
    leaseExpiresAt: '2026-08-25T04:03:00.000Z',
  });
  if (reaper.kind !== 'claimed' || reaper.payloadHash !== 'payload-orphan'
    || reaper.mode !== 'scenario') {
    throw new Error('ARENA_REDIS_REAPER_FENCING_FAILED');
  }

  // Exercise strict generations separately from the ordinary cancel path above.
  // Every identifier includes the per-run token so the existing cleanup only
  // removes this verifier's synthetic records.
  const strictGenerationId = `generation-strict-${token}`;
  const strictRequestId = `request-strict-${token}`;
  const strictActorKey = `user:strict-${token}`;
  const strictProducerToken = `producer-strict-${token}`;
  const strictReaperToken = `reaper-strict-${token}`;
  const strictCreated = await store.reserve({
    actorKey: strictActorKey,
    generationRequestId: strictRequestId,
    generationId: strictGenerationId,
    payloadHash: 'payload-strict',
    producerToken: strictProducerToken,
    strictRandomMatch: true,
    now,
    leaseExpiresAt,
  });
  const strictRunning = await store.markRunning({
    generationId: strictGenerationId, producerToken: strictProducerToken, now, leaseExpiresAt,
  });
  const strictState = await store.readState({ generationId: strictGenerationId, actorKey: strictActorKey });
  const strictCancel = await store.requestCancel({
    generationId: strictGenerationId, actorKey: strictActorKey, reason: 'user', now,
  });
  const strictHeartbeat = await store.heartbeat({
    generationId: strictGenerationId, producerToken: strictProducerToken, now, leaseExpiresAt,
  });
  const strictStateAfterCancel = await store.readState({ generationId: strictGenerationId, actorKey: strictActorKey });
  if (strictCreated.kind !== 'created' || !strictRunning.owned || strictRunning.cancelRequested
    || strictState?.strictRandomMatch !== true || strictState.status !== 'running'
    || strictCancel.kind !== 'strict-active' || !strictHeartbeat.owned || strictHeartbeat.cancelRequested
    || strictStateAfterCancel?.status !== 'running' || strictStateAfterCancel.cancelRequested) {
    throw new Error('ARENA_REDIS_STRICT_CANCEL_OR_MARKER_FAILED');
  }

  const strictExpiredNow = '2026-08-25T04:02:00.000Z';
  const strictReaperExpiresAt = '2026-08-25T04:03:00.000Z';
  const strictEarlyClaim = await store.claimLeaseExpiry({
    generationId: strictGenerationId, actorKey: strictActorKey, reaperToken: strictReaperToken,
    now, leaseExpiresAt: strictReaperExpiresAt,
  });
  const strictReaper = await store.claimLeaseExpiry({
    generationId: strictGenerationId, actorKey: strictActorKey, reaperToken: strictReaperToken,
    now: strictExpiredNow, leaseExpiresAt: strictReaperExpiresAt,
  });
  const strictOldHeartbeat = await store.heartbeat({
    generationId: strictGenerationId, producerToken: strictProducerToken,
    now: strictExpiredNow, leaseExpiresAt: strictReaperExpiresAt,
  });
  const strictOldAppend = await store.appendEvents({
    generationId: strictGenerationId, producerToken: strictProducerToken,
    events: [{ type: 'markdown', data: { chunk: 'old producer must be fenced' } }], now: strictExpiredNow,
  });
  const strictOldTerminal = await store.markTerminal({
    generationId: strictGenerationId, producerToken: strictProducerToken,
    terminal: { status: 'completed' },
    terminalEvent: { type: 'done', data: { ok: true, status: 'completed' } },
    clearTerminalSnapshot: true, now: strictExpiredNow,
  });
  if (strictEarlyClaim.kind !== 'not-expired' || strictReaper.kind !== 'claimed'
    || strictReaper.generationRequestId !== strictRequestId || strictReaper.payloadHash !== 'payload-strict'
    || strictOldHeartbeat.owned || strictOldAppend.owned || strictOldAppend.events.length !== 0
    || strictOldTerminal.owned || strictOldTerminal.applied) {
    throw new Error('ARENA_REDIS_STRICT_REAPER_FENCING_FAILED');
  }
  const strictTerminal = await store.markTerminal({
    generationId: strictGenerationId, producerToken: strictReaperToken,
    terminal: { status: 'producer_lost', code: 'PRODUCER_LEASE_EXPIRED' },
    terminalEvent: { type: 'error', data: { ok: false, status: 'producer_lost', code: 'PRODUCER_LEASE_EXPIRED' } },
    clearTerminalSnapshot: true, now: strictExpiredNow,
  });
  const recoveredStrictState = await store.readState({ generationId: strictGenerationId, actorKey: strictActorKey });
  if (!strictTerminal.owned || !strictTerminal.applied || recoveredStrictState?.strictRandomMatch !== true
    || recoveredStrictState.status !== 'producer_lost') {
    throw new Error('ARENA_REDIS_STRICT_REAPER_TERMINAL_FAILED');
  }

  // Corrupt only a second synthetic state and verify both the read path and the
  // shared Lua mutation guard fail closed without changing that state.
  const corruptGenerationId = `generation-strict-corrupt-${token}`;
  const corruptProducerToken = `producer-strict-corrupt-${token}`;
  await store.reserve({
    actorKey: strictActorKey,
    generationRequestId: `request-strict-corrupt-${token}`,
    generationId: corruptGenerationId,
    payloadHash: 'payload-strict-corrupt',
    producerToken: corruptProducerToken,
    strictRandomMatch: true,
    now,
    leaseExpiresAt,
  });
  await store.markRunning({ generationId: corruptGenerationId, producerToken: corruptProducerToken, now, leaseExpiresAt });
  const corruptStateKey = `mahoshojo:gen:v1:${corruptGenerationId}:state`;
  const originalState = await cleanup.get(corruptStateKey);
  const originalTtl = await cleanup.pTTL(corruptStateKey);
  if (!originalState || originalTtl <= 0) throw new Error('ARENA_REDIS_STRICT_CORRUPT_FIXTURE_MISSING');
  const corruptedState = JSON.stringify({ ...JSON.parse(originalState), strictRandomMatch: 'true' });
  await cleanup.set(corruptStateKey, corruptedState, { PX: originalTtl });
  const corruptReadError: unknown = await store.readState({ generationId: corruptGenerationId, actorKey: strictActorKey })
    .then(() => null, (error: unknown) => error);
  const corruptMutationError: unknown = await store.requestCancel({
    generationId: corruptGenerationId, actorKey: strictActorKey, reason: 'user', now,
  }).then(() => null, (error: unknown) => error);
  if (!(corruptReadError instanceof Error) || !corruptReadError.message.includes('REDIS_GENERATION_STATE_INVALID')
    // RedisRuntime intentionally sanitizes script errors at its public boundary.
    || !(corruptMutationError instanceof Error) || !corruptMutationError.message.includes('REDIS_GENERATION_COMMAND_FAILED')
    || await cleanup.get(corruptStateKey) !== corruptedState) {
    throw new Error('ARENA_REDIS_STRICT_INVALID_MARKER_NOT_REJECTED');
  }

  // Pending admission cannot dispatch, cancel, reap or publish a terminal.
  const pendingGenerationId = `generation-identity-pending-${token}`;
  const pendingProducerToken = `producer-identity-pending-${token}`;
  const pendingCreated = await store.reserve({
    actorKey: strictActorKey, generationRequestId: `request-identity-pending-${token}`, generationId: pendingGenerationId,
    payloadHash: 'payload-identity-pending', producerToken: pendingProducerToken,
    identityCheckPending: true, now, leaseExpiresAt,
  });
  const pendingStateKey = `mahoshojo:gen:v1:${pendingGenerationId}:state`;
  const pendingRaw = await cleanup.get(pendingStateKey);
  const pendingState = await store.readState({ generationId: pendingGenerationId, actorKey: strictActorKey });
  const pendingWrongToken = await store.confirmIdentity!({ generationId: pendingGenerationId, producerToken: `producer-wrong-${token}`, now });
  const pendingExpired = await store.confirmIdentity!({ generationId: pendingGenerationId, producerToken: pendingProducerToken, now: leaseExpiresAt });
  const pendingStart = await store.markRunning({ generationId: pendingGenerationId, producerToken: pendingProducerToken, now, leaseExpiresAt });
  const pendingCancel = await store.requestCancel({ generationId: pendingGenerationId, actorKey: strictActorKey, reason: 'user', now });
  const pendingReaper = await store.claimLeaseExpiry({
    generationId: pendingGenerationId, actorKey: strictActorKey, reaperToken: `reaper-pending-${token}`,
    now: strictExpiredNow, leaseExpiresAt: strictReaperExpiresAt,
  });
  const pendingTerminal = await store.markTerminal({
    generationId: pendingGenerationId, producerToken: pendingProducerToken,
    terminal: { status: 'failed', code: 'SYNTHETIC_PENDING' },
    terminalEvent: { type: 'error', data: { ok: false, status: 'failed', code: 'SYNTHETIC_PENDING' } },
    clearTerminalSnapshot: true, now,
  });
  if (pendingCreated.kind !== 'created' || !pendingRaw || pendingState?.identityCheckPending !== true
    || pendingWrongToken.owned || pendingExpired.owned || pendingStart.owned
    || pendingCancel.kind !== 'strict-active' || pendingReaper.kind !== 'not-expired'
    || pendingTerminal.owned || pendingTerminal.applied || await cleanup.get(pendingStateKey) !== pendingRaw) {
    throw new Error('ARENA_REDIS_IDENTITY_PENDING_FENCE_FAILED');
  }
  const pendingTtlBefore = await cleanup.pTTL(pendingStateKey);
  const pendingConfirmed = await store.confirmIdentity!({ generationId: pendingGenerationId, producerToken: pendingProducerToken, now });
  const pendingTtlAfter = await cleanup.pTTL(pendingStateKey);
  const pendingStateAfterConfirm = await store.readState({ generationId: pendingGenerationId, actorKey: strictActorKey });
  const pendingConfirmedTwice = await store.confirmIdentity!({ generationId: pendingGenerationId, producerToken: pendingProducerToken, now });
  const pendingConfirmedStart = await store.markRunning({ generationId: pendingGenerationId, producerToken: pendingProducerToken, now, leaseExpiresAt });
  const pendingConfirmedCancel = await store.requestCancel({ generationId: pendingGenerationId, actorKey: strictActorKey, reason: 'user', now });
  if (!pendingConfirmed.owned || pendingConfirmedTwice.owned || pendingStateAfterConfirm?.identityCheckPending !== undefined
    || pendingTtlBefore <= 0 || pendingTtlAfter <= 0 || pendingTtlAfter > pendingTtlBefore
    || !pendingConfirmedStart.owned || pendingConfirmedCancel.kind !== 'accepted') {
    throw new Error('ARENA_REDIS_IDENTITY_CONFIRM_FAILED');
  }

  // Exercise all write guards even for an inconsistent running+pending state.
  const invalidPendingId = `generation-identity-inconsistent-${token}`;
  const invalidPendingProducer = `producer-identity-inconsistent-${token}`;
  await store.reserve({
    actorKey: strictActorKey, generationRequestId: `request-identity-inconsistent-${token}`,
    generationId: invalidPendingId, payloadHash: 'payload-identity-inconsistent', producerToken: invalidPendingProducer,
    identityCheckPending: true, now, leaseExpiresAt,
  });
  const invalidPendingStateKey = `mahoshojo:gen:v1:${invalidPendingId}:state`;
  const invalidPendingRaw = await cleanup.get(invalidPendingStateKey);
  if (!invalidPendingRaw) throw new Error('ARENA_REDIS_IDENTITY_INCONSISTENT_FIXTURE_MISSING');
  const invalidPendingRunning = JSON.stringify({ ...JSON.parse(invalidPendingRaw), status: 'running' });
  await cleanup.set(invalidPendingStateKey, invalidPendingRunning, { KEEPTTL: true });
  const inconsistentHeartbeat = await store.heartbeat({ generationId: invalidPendingId, producerToken: invalidPendingProducer, now, leaseExpiresAt });
  const inconsistentAppend = await store.appendEvents({ generationId: invalidPendingId, producerToken: invalidPendingProducer, now,
    events: [{ type: 'markdown', data: { chunk: 'must not emit' } }] });
  const inconsistentSnapshot = await store.writeSnapshot({ generationId: invalidPendingId, producerToken: invalidPendingProducer, now,
    snapshot: { status: 'running', markdown: 'must not save', reasoning: '', lastEventId: null, updatedAt: now } });
  const inconsistentFinalization = await store.claimFinalization({ generationId: invalidPendingId, producerToken: invalidPendingProducer, now, leaseExpiresAt });
  const inconsistentTerminal = await store.markTerminal({ generationId: invalidPendingId, producerToken: invalidPendingProducer,
    terminal: { status: 'completed' }, terminalEvent: { type: 'done', data: { ok: true, status: 'completed' } }, clearTerminalSnapshot: true, now });
  const inconsistentConfirm = await store.confirmIdentity!({ generationId: invalidPendingId, producerToken: invalidPendingProducer, now });
  if (inconsistentHeartbeat.owned || inconsistentAppend.owned || inconsistentAppend.events.length !== 0
    || inconsistentSnapshot.owned || inconsistentFinalization.kind !== 'fenced' || inconsistentTerminal.owned
    || inconsistentTerminal.applied || inconsistentConfirm.owned || await cleanup.get(invalidPendingStateKey) !== invalidPendingRunning
    || await cleanup.exists(`mahoshojo:gen:v1:${invalidPendingId}:events`)) {
    throw new Error('ARENA_REDIS_IDENTITY_PENDING_MUTATION_FAILED');
  }

  const invalidPendingValue = JSON.stringify({ ...JSON.parse(invalidPendingRaw), identityCheckPending: 'false' });
  await cleanup.set(invalidPendingStateKey, invalidPendingValue, { KEEPTTL: true });
  const invalidPendingReadError: unknown = await store.readState({ generationId: invalidPendingId, actorKey: strictActorKey }).then(() => null, (error: unknown) => error);
  const invalidPendingConfirmError: unknown = await store.confirmIdentity!({ generationId: invalidPendingId, producerToken: invalidPendingProducer, now }).then(() => null, (error: unknown) => error);
  if (!(invalidPendingReadError instanceof Error) || !invalidPendingReadError.message.includes('REDIS_GENERATION_STATE_INVALID')
    || !(invalidPendingConfirmError instanceof Error) || !invalidPendingConfirmError.message.includes('REDIS_GENERATION_COMMAND_FAILED')
    || await cleanup.get(invalidPendingStateKey) !== invalidPendingValue) {
    throw new Error('ARENA_REDIS_IDENTITY_INVALID_MARKER_NOT_REJECTED');
  }

  const pendingReleaseId = `generation-identity-release-${token}`;
  const pendingReleaseProducer = `producer-identity-release-${token}`;
  await store.reserve({
    actorKey: strictActorKey, generationRequestId: `request-identity-release-${token}`, generationId: pendingReleaseId,
    payloadHash: 'payload-identity-release', producerToken: pendingReleaseProducer, identityCheckPending: true, now, leaseExpiresAt,
  });
  const pendingReleased = await store.releaseReservation({ generationId: pendingReleaseId, producerToken: pendingReleaseProducer });
  if (!pendingReleased.released || await store.readState({ generationId: pendingReleaseId, actorKey: strictActorKey }) !== null) {
    throw new Error('ARENA_REDIS_IDENTITY_PENDING_RELEASE_FAILED');
  }
  // Pre-cancel stays provisional until its owner has verified durable identity.
  for (const reason of ['user', 'content_policy'] as const) {
    const id = `generation-guarded-cancel-${reason}-${token}`;
    const requestId = `request-guarded-cancel-${reason}-${token}`;
    const cancelToken = `producer-guarded-cancel-${reason}-${token}`;
    const stateKey = `mahoshojo:gen:v1:${id}:state`;
    const eventsKey = `mahoshojo:gen:v1:${id}:events`;
    const pending = await store.requestCancel({
      generationId: id, actorKey: strictActorKey, reason, now, preCancelRequestId: requestId,
      preCancelCheck: { producerToken: cancelToken, leaseExpiresAt },
    });
    const before = await cleanup.get(stateKey);
    const pendingState = await store.readState({ generationId: id, actorKey: strictActorKey });
    const pendingIdentityKey = before ? JSON.parse(before).reservationKey as string : '';
    const pendingIdentity = pendingIdentityKey ? await cleanup.get(pendingIdentityKey) : null;
    const genericConfirmation = await store.confirmIdentity!({ generationId: id, producerToken: cancelToken, now });
    const pendingPost = await writerStore.reserve({
      generationId: id, generationRequestId: requestId, actorKey: strictActorKey,
      payloadHash: 'synthetic-guarded-payload', producerToken: `producer-post-${reason}-${token}`,
      now, leaseExpiresAt, identityCheckPending: true,
    });
    const wrongOwner = await store.confirmPreCancel!({ generationId: id, actorKey: 'user:other', producerToken: cancelToken, now });
    const wrongToken = await store.confirmPreCancel!({ generationId: id, actorKey: strictActorKey, producerToken: `wrong-${token}`, now });
    const expired = await store.confirmPreCancel!({ generationId: id, actorKey: strictActorKey, producerToken: cancelToken, now: leaseExpiresAt });
    if (pending.kind !== 'pre-cancel-pending' || !before || !pendingIdentity
      || pendingState?.identityCheckPending !== true || pendingState.status !== 'reserved' || pendingState.terminal !== null
      || genericConfirmation.owned || pendingPost.kind !== 'pre-cancel-pending'
      || wrongOwner.owned || wrongToken.owned || expired.owned || await cleanup.exists(eventsKey)
      || await cleanup.get(stateKey) !== before || await cleanup.get(pendingIdentityKey) !== pendingIdentity) {
      throw new Error('ARENA_REDIS_PRE_CANCEL_PENDING_FAILED');
    }
    const confirmed = await store.confirmPreCancel!({ generationId: id, actorKey: strictActorKey, producerToken: cancelToken, now });
    const repeated = await store.confirmPreCancel!({ generationId: id, actorKey: strictActorKey, producerToken: cancelToken, now });
    const terminalState = await store.readState({ generationId: id, actorKey: strictActorKey });
    const event = terminalState?.lastEventId ? await store.readEvent({ generationId: id, eventId: terminalState.lastEventId }) : null;
    const eventData = event?.data as { status?: unknown; code?: unknown } | undefined;
    const expectedCode = reason === 'user' ? 'USER_CANCELLED' : 'CONTENT_POLICY_CANCELLED';
    const latePost = await writerStore.reserve({
      generationId: id, generationRequestId: requestId, actorKey: strictActorKey,
      payloadHash: 'synthetic-guarded-payload', producerToken: `producer-post-${reason}-${token}`,
      now, leaseExpiresAt, identityCheckPending: true,
    });
    if (!confirmed.owned || confirmed.cancelReason !== reason || repeated.owned
      || terminalState?.status !== 'cancelled' || terminalState.identityCheckPending !== undefined
      || terminalState.terminal?.code !== expectedCode || event?.type !== 'done' || eventData?.status !== 'cancelled'
      || eventData.code !== expectedCode || latePost.kind !== 'reused' || latePost.generationId !== id) {
      throw new Error('ARENA_REDIS_PRE_CANCEL_CONFIRM_FAILED');
    }
  }

  // Existing identity or orphan replay data is evidence of uncertainty, not
  // permission to overwrite a possibly active generation with a tombstone.
  const remnantId = `generation-guarded-remnant-${token}`;
  const remnantRequestId = `request-guarded-remnant-${token}`;
  await store.reserve({
    generationId: remnantId, generationRequestId: remnantRequestId, actorKey: strictActorKey,
    payloadHash: 'synthetic-remnant-payload', producerToken: `producer-remnant-${token}`, now, leaseExpiresAt,
  });
  const remnantStateKey = `mahoshojo:gen:v1:${remnantId}:state`;
  const remnantRaw = await cleanup.get(remnantStateKey);
  if (!remnantRaw) throw new Error('ARENA_REDIS_PRE_CANCEL_REMNANT_FIXTURE_MISSING');
  const remnantIdentityKey = JSON.parse(remnantRaw).reservationKey as string;
  const remnantIdentity = await cleanup.get(remnantIdentityKey);
  await cleanup.unlink(remnantStateKey);
  const remnantCancel = await store.requestCancel({
    generationId: remnantId, actorKey: strictActorKey, reason: 'user', now, preCancelRequestId: remnantRequestId,
    preCancelCheck: { producerToken: `producer-remnant-cancel-${token}`, leaseExpiresAt },
  });
  if (remnantCancel.kind !== 'not-found' || await cleanup.get(remnantIdentityKey) !== remnantIdentity
    || await cleanup.exists(remnantStateKey)) throw new Error('ARENA_REDIS_PRE_CANCEL_REMNANT_OVERWRITTEN');
  for (const orphan of ['events', 'snapshot'] as const) {
    const id = `generation-guarded-orphan-${orphan}-${token}`;
    const orphanKey = `mahoshojo:gen:v1:${id}:${orphan}`;
    if (orphan === 'events') await cleanup.xAdd(orphanKey, '*', { type: 'synthetic', data: '{}' });
    else await cleanup.set(orphanKey, 'synthetic snapshot', { PX: 60_000 });
    await cleanup.pExpire(orphanKey, 60_000);
    const result = await store.requestCancel({
      generationId: id, actorKey: strictActorKey, reason: 'user', now,
      preCancelRequestId: `request-guarded-orphan-${orphan}-${token}`,
      preCancelCheck: { producerToken: `producer-orphan-${orphan}-${token}`, leaseExpiresAt },
    });
    if (result.kind !== 'not-found' || !await cleanup.exists(orphanKey)
      || await cleanup.exists(`mahoshojo:gen:v1:${id}:state`)) throw new Error('ARENA_REDIS_PRE_CANCEL_ORPHAN_OVERWRITTEN');
  }

  const raceId = `generation-guarded-race-${token}`;
  const raceRequestId = `request-guarded-race-${token}`;
  const race = await Promise.all([
    store.requestCancel({ generationId: raceId, actorKey: strictActorKey, reason: 'user', now,
      preCancelRequestId: raceRequestId, preCancelCheck: { producerToken: `producer-cancel-race-${token}`, leaseExpiresAt } }),
    writerStore.reserve({ generationId: raceId, generationRequestId: raceRequestId, actorKey: strictActorKey,
      payloadHash: 'synthetic-race-payload', producerToken: `producer-post-race-${token}`, now, leaseExpiresAt, identityCheckPending: true }),
  ]);
  if (!((race[0].kind === 'pre-cancel-pending' && race[1].kind === 'pre-cancel-pending')
    || (race[0].kind === 'strict-active' && race[1].kind === 'created'))) {
    throw new Error('ARENA_REDIS_PRE_CANCEL_RACE_FAILED');
  }

  console.info(JSON.stringify({
    arenaRedis: true,
    reservation: true,
    replay: true,
    rankingArrayRoundTrip: true,
    ownerScope: true,
    cancel: true,
    terminalCas: true,
    finalizationCas: true,
    reaperFencing: true,
    fencing: true,
    exactTrim: true,
    blockingTrimRace: true,
    sameRuntimeReadWriteIsolation: true,
    blockingPoolIdleStable: true,
    expiredProducerFencing: true,
    strictMarkerRoundTrip: true,
    strictCancelBlocked: true,
    strictReaperFencing: true,
    strictInvalidMarkerRejected: true,
    identityPendingFence: true,
    identityConfirmCas: true,
    identityPendingRelease: true,
    guardedPreCancelCas: true,
    guardedPreCancelRace: true,
    streamMissing: true,
    terminalTtl: true,
  }));
} finally {
  console.error = originalConsoleError;
  await redis.close();
  await redisWriter.close();
  if (!cleanup.isOpen) await cleanup.connect();
  for await (const key of cleanup.scanIterator({
    MATCH: `mahoshojo:gen:v1:*${token}*`,
    COUNT: 100,
  })) {
    await cleanup.unlink(key);
  }
  await cleanup.quit();
}
