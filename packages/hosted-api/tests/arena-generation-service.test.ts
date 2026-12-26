import { describe, expect, test, vi } from 'vitest';

import {
  ArenaGenerationFinalizationPendingError,
  issueArenaGenerationRoomStartContext,
  ROOM_GENERATION_LEGACY_START_VERSION,
  createArenaGenerationService,
  isArenaGenerationDispatchReady,
  MAX_ARENA_CREATE_BODY_BYTES,
  type ArenaGenerationExecutor,
  type ArenaGenerationRejectedTerminalRecorder,
  type ArenaGenerationTerminalRecord,
  type ArenaGenerationTerminalStore,
  type GenerationReplayStore,
  type GenerationReplayStoreState,
  type GenerationStreamEvent,
  type StrictMatchIdentity,
} from '../src/arena-generation/service';
import {
  parseGenerationSseBlock,
  projectArenaTelemetryForClient,
} from '../src/arena-generation/sse';

const readResponseText = async (response: Response): Promise<string> => response.text();

class MemoryReplayStore implements GenerationReplayStore {
  readonly requests = new Map<string, {
    payloadHash: string;
    generationId: string;
    preparationSeed: string | null;
    preparationVersion: string | null;
  }>();
  readonly states = new Map<string, GenerationReplayStoreState>();
  readonly events = new Map<string, GenerationStreamEvent[]>();
  reserveUnavailable = false;
  markRunningUnavailable = false;
  appendUnavailable = false;
  cancelUnavailable = false;
  cancelBeforeMarkRunning = false;
  markTerminalCalls = 0;
  writeSnapshotCalls = 0;
  readonly appendBatches: Array<GenerationStreamEvent[]> = [];

  async reserve(input: Parameters<GenerationReplayStore['reserve']>[0]) {
    if (this.reserveUnavailable) throw new Error('redis unavailable');
    const key = `${input.actorKey}:${input.generationRequestId}`;
    const previous = this.requests.get(key);
    if (previous) {
      return previous.payloadHash === input.payloadHash
        ? {
          kind: 'reused' as const,
          generationId: previous.generationId,
          preparationSeed: previous.preparationSeed,
          preparationVersion: previous.preparationVersion,
        }
        : { kind: 'conflict' as const };
    }
    this.requests.set(key, {
      payloadHash: input.payloadHash,
      generationId: input.generationId,
      preparationSeed: input.preparationSeed ?? null,
      preparationVersion: input.preparationVersion ?? null,
    });
    this.states.set(input.generationId, {
      actorKey: input.actorKey,
      generationId: input.generationId,
      generationRequestId: input.generationRequestId,
      payloadHash: input.payloadHash,
      ...(input.strictRandomMatch === true ? { strictRandomMatch: true } : {}),
      ...('identityCheckPending' in input && input.identityCheckPending === true ? { identityCheckPending: true } : {}),
      producerToken: input.producerToken,
      status: 'reserved',
      lastEventId: null,
      updatedAt: input.now,
      leaseExpiresAt: input.leaseExpiresAt,
      snapshot: null,
      terminal: null,
      intendedTerminal: null,
      cancelRequested: false,
      cancelReason: null,
      preparationSeed: input.preparationSeed ?? null,
      preparationVersion: input.preparationVersion ?? null,
    });
    return {
      kind: 'created' as const,
      generationId: input.generationId,
      preparationSeed: input.preparationSeed ?? null,
      preparationVersion: input.preparationVersion ?? null,
    };
  }

  async confirmIdentity(input: { generationId: string; producerToken: string; now: string }) {
    const state = this.states.get(input.generationId);
    if (!state || state.producerToken !== input.producerToken || state.status !== 'reserved'
      || !('identityCheckPending' in state) || state.identityCheckPending !== true
      || !state.leaseExpiresAt || Date.parse(state.leaseExpiresAt) <= Date.parse(input.now)) {
      return { owned: false };
    }
    this.states.set(input.generationId, { ...state, identityCheckPending: false });
    return { owned: true };
  }

  async markRunning(input: Parameters<GenerationReplayStore['markRunning']>[0]) {
    if (this.markRunningUnavailable) throw new Error('redis unavailable');
    const state = this.states.get(input.generationId)!;
    if (state.producerToken !== input.producerToken
      || ('identityCheckPending' in state && state.identityCheckPending === true)) {
      return { owned: false, cancelRequested: false };
    }
    if (this.cancelBeforeMarkRunning) {
      this.states.set(input.generationId, {
        ...state,
        status: 'finalizing',
        cancelRequested: true,
        cancelReason: 'user',
        updatedAt: input.now,
        leaseExpiresAt: input.leaseExpiresAt,
      });
      return { owned: true, cancelRequested: true, cancelReason: 'user' as const };
    }
    this.states.set(input.generationId, {
      ...state,
      status: 'running',
      updatedAt: input.now,
      leaseExpiresAt: input.leaseExpiresAt,
    });
    return { owned: true, cancelRequested: false };
  }

  async claimFinalization(input: Parameters<GenerationReplayStore['claimFinalization']>[0]) {
    const state = this.states.get(input.generationId);
    if (!state || state.producerToken !== input.producerToken) return { kind: 'fenced' as const };
    this.states.set(input.generationId, {
      ...state,
      status: 'finalizing',
      updatedAt: input.now,
      leaseExpiresAt: input.leaseExpiresAt,
      intendedTerminal: state.cancelRequested
        ? { status: 'cancelled', code: 'USER_CANCELLED' }
        : input.terminal ?? state.intendedTerminal ?? null,
    });
    return state.cancelRequested
      ? { kind: 'cancelled' as const, cancelReason: state.cancelReason ?? 'user' as const }
      : { kind: 'claimed' as const };
  }

  async claimLeaseExpiry(input: Parameters<GenerationReplayStore['claimLeaseExpiry']>[0]) {
    const state = this.states.get(input.generationId);
    if (!state) return { kind: 'not-found' as const };
    if (state.actorKey !== input.actorKey) return { kind: 'forbidden' as const };
    if (state.terminal) return { kind: 'terminal' as const, status: state.terminal.status };
    if (!state.leaseExpiresAt || Date.parse(state.leaseExpiresAt) > Date.parse(input.now)) {
      return { kind: 'not-expired' as const };
    }
    this.states.set(input.generationId, {
      ...state,
      producerToken: input.reaperToken,
      status: 'finalizing',
      updatedAt: input.now,
      leaseExpiresAt: input.leaseExpiresAt,
    });
    return {
      kind: 'claimed' as const,
      generationRequestId: state.generationRequestId,
      payloadHash: state.payloadHash,
      mode: state.mode ?? null,
      intendedTerminal: state.intendedTerminal ?? null,
    };
  }

  async releaseReservation(input: Parameters<GenerationReplayStore['releaseReservation']>[0]) {
    const state = this.states.get(input.generationId);
    if (!state || state.producerToken !== input.producerToken || state.status !== 'reserved') {
      return { released: false };
    }
    this.states.delete(input.generationId);
    for (const [key, request] of this.requests) {
      if (request.generationId === input.generationId) this.requests.delete(key);
    }
    return { released: true };
  }

  async heartbeat(input: Parameters<GenerationReplayStore['heartbeat']>[0]) {
    const state = this.states.get(input.generationId)!;
    if (state.producerToken !== input.producerToken) {
      return { owned: false, cancelRequested: false };
    }
    this.states.set(input.generationId, {
      ...state,
      updatedAt: input.now,
      leaseExpiresAt: input.leaseExpiresAt,
    });
    return state.cancelRequested
      ? {
        owned: true,
        cancelRequested: true,
        cancelReason: state.cancelReason ?? 'user' as const,
      }
      : { owned: true, cancelRequested: false };
  }

  async appendEvents(input: Parameters<GenerationReplayStore['appendEvents']>[0]) {
    if (this.appendUnavailable) throw new Error('redis append unavailable');
    const state = this.states.get(input.generationId)!;
    if (state.producerToken !== input.producerToken) return { owned: false, events: [] };
    const current = this.events.get(input.generationId) ?? [];
    const appended = input.events.map((event, index) => ({
      ...event,
      id: `${current.length + index + 1}-0`,
    }));
    this.events.set(input.generationId, [...current, ...appended]);
    this.appendBatches.push(appended);
    this.states.set(input.generationId, {
      ...state,
      lastEventId: appended.at(-1)?.id ?? state.lastEventId,
      updatedAt: input.now,
    });
    return { owned: true, events: appended };
  }

  async writeSnapshot(input: Parameters<GenerationReplayStore['writeSnapshot']>[0]) {
    this.writeSnapshotCalls += 1;
    const state = this.states.get(input.generationId)!;
    if (state.producerToken !== input.producerToken) return { owned: false };
    this.states.set(input.generationId, {
      ...state,
      snapshot: input.snapshot,
      updatedAt: input.now,
    });
    return { owned: true };
  }

  async readSnapshot(input: Parameters<GenerationReplayStore['readSnapshot']>[0]) {
    return this.states.get(input.generationId)?.snapshot ?? null;
  }

  async readAfter(input: Parameters<GenerationReplayStore['readAfter']>[0]) {
    const events = this.events.get(input.generationId) ?? [];
    if (!input.after) return { kind: 'events' as const, events };
    const index = events.findIndex((event) => event.id === input.after);
    return index < 0
      ? { kind: 'window-lost' as const, events: [] }
      : { kind: 'events' as const, events: events.slice(index + 1) };
  }

  async readEvent(input: Parameters<GenerationReplayStore['readEvent']>[0]) {
    return (this.events.get(input.generationId) ?? [])
      .find((event) => event.id === input.eventId) ?? null;
  }

  async markTerminal(input: Parameters<GenerationReplayStore['markTerminal']>[0]) {
    this.markTerminalCalls += 1;
    const state = this.states.get(input.generationId)!;
    if (state.producerToken !== input.producerToken) return { owned: false, applied: false };
    if (state.terminal) return { owned: true, applied: false };
    const current = this.events.get(input.generationId) ?? [];
    const event = input.terminalEvent ? {
      ...input.terminalEvent,
      id: `${current.length + 1}-0`,
    } : undefined;
    if (event) this.events.set(input.generationId, [...current, event]);
    this.states.set(input.generationId, {
      ...state,
      status: input.terminal.status,
      terminal: input.terminal,
      intendedTerminal: null,
      lastEventId: event?.id ?? state.lastEventId,
      snapshot: input.terminalSnapshot ? {
        ...input.terminalSnapshot,
        lastEventId: event?.id ?? input.terminalSnapshot.lastEventId,
      } : input.clearTerminalSnapshot ? null : state.snapshot,
      updatedAt: input.now,
      leaseExpiresAt: null,
    });
    return { owned: true, applied: true, ...(event ? { event } : {}) };
  }

  async readState(input: Parameters<GenerationReplayStore['readState']>[0]) {
    const state = this.states.get(input.generationId) ?? null;
    return !state || (input.actorKey && state.actorKey !== input.actorKey) ? null : state;
  }

  async requestCancel(input: Parameters<GenerationReplayStore['requestCancel']>[0]) {
    if (this.cancelUnavailable) throw new Error('redis unavailable');
    const state = this.states.get(input.generationId);
    if (!state) return { kind: 'not-found' as const };
    if (state.actorKey !== input.actorKey) return { kind: 'forbidden' as const };
    if (state.terminal) return { kind: 'terminal' as const, status: state.terminal.status };
    if (state.status === 'finalizing') return { kind: 'finalizing' as const };
    const cancelReason = state.cancelRequested
      ? state.cancelReason ?? 'user'
      : input.reason;
    this.states.set(input.generationId, {
      ...state,
      cancelRequested: true,
      cancelReason,
    });
    return { kind: 'accepted' as const, cancelReason };
  }
}

const createRequest = (generationRequestId: string, value = 'same') => new Request(
  'https://example.test/api/arena/generate-stream?format=sse',
  {
    method: 'POST',
    headers: {
      Accept: 'text/event-stream',
      Authorization: 'Bearer test-actor',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ generationRequestId, value }),
  },
);

const createStrictRequest = (generationRequestId: string) => new Request(
  'https://example.test/api/arena/generate-stream?format=sse',
  {
    method: 'POST',
    headers: {
      Accept: 'text/event-stream',
      Authorization: 'Bearer test-actor',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ generationRequestId, value: 'same', strictRandomMatch: true }),
  },
);

const strictRequestHash = 'hash:{"value":"same","strictRandomMatch":true}';
const lostStrictIdentity = (overrides: Partial<StrictMatchIdentity> = {}): StrictMatchIdentity => ({
  generationId: 'generation-1', userId: 42, generationRequestId: 'request-1',
  payloadHash: strictRequestHash, status: 'locked', ...overrides,
});

const reserveStrictRunning = async (
  store: MemoryReplayStore,
  leaseExpiresAt = '2026-08-25T03:01:00.000Z',
  generationId = 'generation-1',
  generationRequestId = 'request-1',
) => {
  await store.reserve({
    actorKey: 'user:42', generationRequestId, generationId,
    payloadHash: 'payload-hash', producerToken: 'producer-token-1', strictRandomMatch: true,
    now: '2026-08-25T03:00:00.000Z', leaseExpiresAt,
  });
  await store.markRunning({
    generationId, producerToken: 'producer-token-1',
    now: '2026-08-25T03:00:00.000Z', leaseExpiresAt,
  });
};

const createService = (
  store: MemoryReplayStore,
  executor: ArenaGenerationExecutor,
  options: {
    deltaFlushIntervalMs?: number;
    deltaFlushBytes?: number;
    snapshotFlushIntervalMs?: number;
    snapshotFlushBytes?: number;
    snapshotMaxBytes?: number;
    replayPollMs?: number;
    heartbeatIntervalMs?: number;
    leaseDurationMs?: number;
    now?: () => Date;
    deriveGenerationId?: (_input: { actorKey: string; generationRequestId: string }) => Promise<string>;
    terminalStore?: ArenaGenerationTerminalStore;
    authenticated?: boolean;
    actorKey?: string;
    actorResponseHeaders?: Record<string, string>;
    observer?: { observeArenaGeneration(_observation: unknown): void };
    rejectedTerminalRecorder?: ArenaGenerationRejectedTerminalRecorder;
    productionDeltaDefaults?: boolean;
  } = {},
) => createArenaGenerationService({
  store,
  executor: {
    ...executor,
    ...(executor.finishStrictMatch && !executor.readStrictMatchIdentity ? {
      readStrictMatchIdentity: async (generationId: string): Promise<StrictMatchIdentity | null> => {
        const state = store.states.get(generationId);
        if (!state?.strictRandomMatch || state.status === 'reserved') return null;
        const userId = Number(state.actorKey.slice('user:'.length));
        if (!Number.isSafeInteger(userId) || userId <= 0) return null;
        return { generationId, userId, generationRequestId: state.generationRequestId, payloadHash: state.payloadHash, status: 'locked' };
      },
    } : {}),
  },
  resolveActor: async () => options.authenticated === false ? null : ({
    actorKey: options.actorKey ?? 'user:42',
    responseHeaders: options.actorResponseHeaders,
  }),
  deriveGenerationId: options.deriveGenerationId ?? (async () => 'generation-1'),
  now: options.now ?? (() => new Date('2026-08-25T04:00:00.000Z')),
  hashPayload: async (payload) => `hash:${JSON.stringify(payload)}`,
  heartbeatIntervalMs: options.heartbeatIntervalMs ?? 60_000,
  leaseDurationMs: options.leaseDurationMs ?? 120_000,
  replayPollMs: options.replayPollMs ?? 1,
  ...(options.productionDeltaDefaults ? {} : {
    deltaFlushIntervalMs: options.deltaFlushIntervalMs ?? 5,
    deltaFlushBytes: options.deltaFlushBytes ?? 1_024,
  }),
  ...(options.snapshotFlushIntervalMs === undefined
    ? {}
    : { snapshotFlushIntervalMs: options.snapshotFlushIntervalMs }),
  ...(options.snapshotFlushBytes === undefined
    ? {}
    : { snapshotFlushBytes: options.snapshotFlushBytes }),
  ...(options.snapshotMaxBytes !== undefined
    ? { snapshotMaxBytes: options.snapshotMaxBytes }
    : {}),
  ...(options.terminalStore ? { terminalStore: options.terminalStore } : {}),
  ...(options.observer ? { observer: options.observer } : {}),
  ...(options.rejectedTerminalRecorder
    ? { rejectedTerminalRecorder: options.rejectedTerminalRecorder }
    : {}),
});

describe('Arena generation lifecycle service', () => {
  describe('pre-cancel guard for strict matches', () => {
    const setup = async (input: { identityError?: boolean; terminal?: 'not-found' | 'pending' | 'error'; noMatch?: boolean } = {}) => {
      const { createMemoryGenerationReplayStore } = await import('../src/arena-generation/memory-replay-store');
      const memory = createMemoryGenerationReplayStore();
      const requestCancel = vi.fn(memory.requestCancel);
      const confirmPreCancel = vi.fn(memory.confirmPreCancel!);
      const store: GenerationReplayStore = { ...memory, requestCancel, confirmPreCancel };
      const execute = vi.fn(async () => ({ status: 'completed' as const }));
      const readStrictMatchIdentity = vi.fn(async () => {
        if (input.identityError) throw new Error('D1 unavailable');
        return input.noMatch ? null : lostStrictIdentity();
      });
      const terminalStore: ArenaGenerationTerminalStore = {
        readOwnedTerminal: vi.fn(async () => null),
        inspectOwnedFinalization: vi.fn(async () => {
          if (input.terminal === 'error') throw new Error('D1 finalization unavailable');
          return input.terminal === 'pending'
            ? { kind: 'pending' as const, payloadHash: strictRequestHash }
            : { kind: 'not-found' as const };
        }),
      };
      const service = createArenaGenerationService({
        store, executor: { execute, readStrictMatchIdentity }, terminalStore,
        resolveActor: async () => ({ actorKey: 'user:42' }),
        deriveGenerationId: async () => 'generation-1',
        now: () => new Date('2026-08-25T04:00:00.000Z'),
        hashPayload: async (payload) => `hash:${JSON.stringify(payload)}`,
      });
      const request = () => new Request('https://example.test/api/arena/generate-stream', {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ generationRequestId: 'request-1', reason: 'user' }),
      });
      return { memory, requestCancel, confirmPreCancel, execute, readStrictMatchIdentity, terminalStore, service, request };
    };

    test.each(['not-found', 'pending', 'error'] as const)(
      'does not create a pre-cancel tombstone or claim a strict producer stopped when terminal is %s', async (terminal) => {
        const testCase = await setup({ terminal });
        const response = await testCase.service.cancelRequest(testCase.request());
        expect(response.status).toBe(503);
        const body = await response.json();
        expect(body).toMatchObject({ code: 'STRICT_MATCH_ACTIVE', generationId: 'generation-1', cancelled: false });
        expect(body).not.toHaveProperty('status');
        expect(testCase.readStrictMatchIdentity).toHaveBeenCalledWith('generation-1');
        expect(testCase.requestCancel).toHaveBeenCalledOnce();
        expect(testCase.confirmPreCancel).not.toHaveBeenCalled();
        expect(await testCase.memory.readState({ generationId: 'generation-1', actorKey: 'user:42' })).toMatchObject({
          identityCheckPending: true, status: 'reserved', terminal: null, cancelRequested: false,
        });
        expect(testCase.execute).not.toHaveBeenCalled();
      },
    );

    test('does not create a pre-cancel tombstone when strict-match lookup fails', async () => {
      const testCase = await setup({ identityError: true });
      const response = await testCase.service.cancelRequest(testCase.request());
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ code: 'GENERATION_STATE_UNAVAILABLE' });
      expect(testCase.requestCancel).toHaveBeenCalledOnce();
      expect(testCase.confirmPreCancel).not.toHaveBeenCalled();
      expect(await testCase.memory.readState({ generationId: 'generation-1', actorKey: 'user:42' })).toMatchObject({
        identityCheckPending: true, status: 'reserved', terminal: null, cancelRequested: false,
      });
      expect(testCase.execute).not.toHaveBeenCalled();
    });

    test('still creates the ordinary pre-cancel tombstone when D1 confirms no strict match', async () => {
      const testCase = await setup({ noMatch: true });
      const response = await testCase.service.cancelRequest(testCase.request());
      expect(response.status).toBe(202);
      expect(await response.json()).toMatchObject({ generationId: 'generation-1', status: 'cancelled', cancelled: true });
      expect(testCase.requestCancel).toHaveBeenCalledOnce();
      expect(testCase.confirmPreCancel).toHaveBeenCalledOnce();
      expect(await testCase.memory.readState({ generationId: 'generation-1', actorKey: 'user:42' })).toMatchObject({
        generationRequestId: 'request-1', status: 'cancelled', cancelRequested: true,
      });
    });
  });

  describe('two-phase pre-cancel verification', () => {
    const setup = async () => {
      const { createMemoryGenerationReplayStore } = await import('../src/arena-generation/memory-replay-store');
      const clock = { now: new Date('2026-08-25T04:00:00.000Z') };
      const memory = createMemoryGenerationReplayStore({ now: () => clock.now.getTime() });
      const trace: string[] = [];
      const identity = vi.fn<NonNullable<ArenaGenerationExecutor['readStrictMatchIdentity']>>(async () => null);
      const terminal = vi.fn<NonNullable<ArenaGenerationTerminalStore['inspectOwnedFinalization']>>(async () => ({ kind: 'not-found' }));
      const requestCancel = vi.fn<GenerationReplayStore['requestCancel']>(async (input) => {
        trace.push('requestCancel');
        return memory.requestCancel(input);
      });
      const confirmPreCancel = vi.fn<NonNullable<GenerationReplayStore['confirmPreCancel']>>(async (input) => {
        trace.push('confirm');
        return memory.confirmPreCancel!(input);
      });
      const execute = vi.fn<ArenaGenerationExecutor['execute']>(async () => ({ status: 'completed' }));
      const terminalStore: ArenaGenerationTerminalStore = {
        readOwnedTerminal: vi.fn(async () => null),
        inspectOwnedFinalization: async (input) => { trace.push('terminal'); return terminal(input); },
      };
      const store: GenerationReplayStore = { ...memory, requestCancel, confirmPreCancel };
      const service = createArenaGenerationService({
        store,
        executor: {
          execute, finishStrictMatch: vi.fn(async () => true), readActiveStrictMatch: vi.fn(async () => null),
          readStrictMatchIdentity: async (generationId) => { trace.push('identity'); return identity(generationId); },
        },
        terminalStore,
        resolveActor: async () => ({ actorKey: 'user:42' }),
        deriveGenerationId: async () => 'generation-1',
        now: () => clock.now,
        hashPayload: async (payload) => `hash:${JSON.stringify(payload)}`,
        leaseDurationMs: 1000,
        replayPollMs: 1,
      });
      const request = () => new Request('https://example.test/api/arena/generate-stream', {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ generationRequestId: 'request-1', reason: 'user' }),
      });
      return { clock, memory, trace, identity, terminal, requestCancel, confirmPreCancel, execute, service, request };
    };

    test('keeps pending cancellation invisible until D1 recheck and CAS, then blocks late POST', async () => {
      const testCase = await setup();
      let unblock!: () => void;
      let announce!: () => void;
      const gate = new Promise<void>((resolve) => { unblock = resolve; });
      const waiting = new Promise<void>((resolve) => { announce = resolve; });
      testCase.identity.mockImplementationOnce(async () => { announce(); await gate; return null; });
      const cancelPromise = testCase.service.cancelRequest(testCase.request());
      await waiting;

      expect(testCase.requestCancel).toHaveBeenCalledWith(expect.objectContaining({
        preCancelRequestId: 'request-1', preCancelCheck: expect.objectContaining({ producerToken: expect.any(String), leaseExpiresAt: expect.any(String) }),
      }));
      expect(await testCase.memory.readState({ generationId: 'generation-1', actorKey: 'user:42' })).toMatchObject({
        identityCheckPending: true, status: 'reserved', terminal: null, cancelRequested: false,
      });
      const status = await testCase.service.status(new Request('https://example.test/status'), { generationId: 'generation-1' });
      expect(status.status).toBe(503);
      const concurrentPost = await testCase.service.create(createRequest('request-1'));
      expect(concurrentPost.status).toBe(503);
      expect(testCase.confirmPreCancel).not.toHaveBeenCalled();
      expect(testCase.execute).not.toHaveBeenCalled();

      unblock();
      const cancelled = await cancelPromise;
      expect(cancelled.status).toBe(202);
      expect(await cancelled.json()).toMatchObject({ generationId: 'generation-1', status: 'cancelled', cancelled: true });
      expect(testCase.confirmPreCancel).toHaveBeenCalledOnce();
      expect(testCase.trace)
        .toEqual(['requestCancel', 'identity', 'terminal', 'terminal', 'terminal', 'confirm']);
      const latePost = await testCase.service.create(createRequest('request-1'));
      expect(latePost.status).toBe(200);
      expect(await latePost.text()).toContain('"status":"cancelled"');
      expect(testCase.execute).not.toHaveBeenCalled();
    });

    test.each(['strict locked', 'old strict identity', 'match unavailable', 'terminal pending', 'terminal unavailable'])(
      'does not confirm cancellation when %s is discovered after the pending write', async (failure) => {
        const testCase = await setup();
        if (failure === 'strict locked') testCase.identity.mockResolvedValueOnce(lostStrictIdentity());
        if (failure === 'old strict identity') testCase.identity.mockResolvedValueOnce(lostStrictIdentity({ status: 'finished' }));
        if (failure === 'match unavailable') testCase.identity.mockRejectedValueOnce(new Error('D1 unavailable'));
        if (failure === 'terminal pending') testCase.terminal.mockResolvedValueOnce({ kind: 'pending', payloadHash: null });
        if (failure === 'terminal unavailable') testCase.terminal.mockRejectedValueOnce(new Error('D1 unavailable'));

        const response = await testCase.service.cancelRequest(testCase.request());
        expect([409, 503]).toContain(response.status);
        const body = await response.json();
        expect(body.cancelled).not.toBe(true);
        expect(body.status).not.toBe('finalizing');
        expect(testCase.confirmPreCancel).not.toHaveBeenCalled();
        expect(testCase.execute).not.toHaveBeenCalled();
        expect(await testCase.memory.readState({ generationId: 'generation-1', actorKey: 'user:42' })).toMatchObject({
          identityCheckPending: true, status: 'reserved', terminal: null,
        });
      },
    );

    test.each(['wrong token', 'expired lease', 'unknown outcome'])(
      'does not report accepted cancellation after %s confirmation', async (failure) => {
        const testCase = await setup();
        if (failure === 'wrong token') testCase.confirmPreCancel.mockImplementation(async (input) => testCase.memory.confirmPreCancel!({ ...input, producerToken: 'wrong-token' }));
        if (failure === 'unknown outcome') testCase.confirmPreCancel.mockRejectedValue(new Error('Redis confirmation outcome unknown'));
        if (failure === 'expired lease') testCase.terminal.mockImplementationOnce(async () => {
          testCase.clock.now = new Date('2026-08-25T04:01:00.000Z');
          return { kind: 'not-found' };
        });

        const response = await testCase.service.cancelRequest(testCase.request());
        expect(response.status).toBe(503);
        const body = await response.json();
        expect(body.cancelled).not.toBe(true);
        expect(testCase.confirmPreCancel).toHaveBeenCalledOnce();
        expect(await testCase.memory.readState({ generationId: 'generation-1', actorKey: 'user:42' })).toMatchObject({
          identityCheckPending: true, status: 'reserved', terminal: null,
        });
        expect(testCase.execute).not.toHaveBeenCalled();
      },
    );

    test('returns the actual completed status without confirming a new pre-cancel', async () => {
      const testCase = await setup();
      await testCase.memory.reserve({
        actorKey: 'user:42', generationId: 'generation-1', generationRequestId: 'request-1',
        payloadHash: strictRequestHash, strictRandomMatch: true, producerToken: 'producer-token',
        now: '2026-08-25T04:00:00.000Z', leaseExpiresAt: '2026-08-25T04:01:00.000Z',
      });
      await testCase.memory.markTerminal({
        generationId: 'generation-1', producerToken: 'producer-token',
        terminal: { status: 'completed', resultRef: 'r2:finished' },
        terminalEvent: { type: 'done', data: { ok: true, status: 'completed', resultRef: 'r2:finished' } },
        clearTerminalSnapshot: true,
        now: '2026-08-25T04:00:00.000Z',
      });
      const response = await testCase.service.cancelRequest(testCase.request());
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ generationId: 'generation-1', status: 'completed', cancelled: false });
      expect(testCase.confirmPreCancel).not.toHaveBeenCalled();
      expect(testCase.requestCancel).toHaveBeenCalledOnce();
      expect(testCase.identity).not.toHaveBeenCalled();
    });

    test('returns a matching durable terminal when Redis has no prior state', async () => {
      const testCase = await setup();
      const terminal: ArenaGenerationTerminalRecord = {
        generationId: 'generation-1', generationRequestId: 'request-1', status: 'completed',
        updatedAt: '2026-08-25T03:00:00.000Z', resultRef: 'r2:finished', markdown: 'done', reasoning: '',
        payloadHash: 'hash:{"value":"same"}', contentAvailable: true,
      };
      testCase.terminal.mockResolvedValue({ kind: 'terminal', terminal });
      const response = await testCase.service.cancelRequest(testCase.request());
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ generationId: 'generation-1', status: 'completed', cancelled: false });
      expect(testCase.confirmPreCancel).not.toHaveBeenCalled();
      expect(testCase.execute).not.toHaveBeenCalled();
      expect(await testCase.memory.readState({ generationId: 'generation-1', actorKey: 'user:42' })).toMatchObject({
        identityCheckPending: true, status: 'reserved', terminal: null,
      });
    });

    test('only replays an exact durable result behind a pending pre-cancel fence', async () => {
      const t = await setup();
      t.identity.mockResolvedValue(lostStrictIdentity());
      expect((await t.service.cancelRequest(t.request())).status).toBe(503);
      const status = () => t.service.status(new Request('https://example.test/status'), { generationId: 'generation-1' });
      const terminal: ArenaGenerationTerminalRecord = {
        generationId: 'generation-1', generationRequestId: 'request-1', status: 'completed',
        updatedAt: '2026-08-25T03:00:00.000Z', resultRef: 'r2:finished', markdown: 'done', reasoning: '',
        payloadHash: strictRequestHash, contentAvailable: true,
      };
      t.terminal.mockResolvedValue({ kind: 'terminal', terminal });
      t.identity.mockResolvedValue(lostStrictIdentity({ payloadHash: 'different' }));
      expect((await status()).status).toBe(503);
      expect((await t.service.create(createStrictRequest('request-1'))).status).toBe(503);
      t.identity.mockResolvedValue(lostStrictIdentity());
      expect((await status()).status).toBe(200);
      expect((await t.service.create(createRequest('request-1'))).status).toBe(503);
      const replay = await t.service.create(createStrictRequest('request-1'));
      expect(replay.status).toBe(200);
      expect(await replay.text()).toContain('completed');
      expect(t.execute).not.toHaveBeenCalled();
      expect(t.confirmPreCancel).not.toHaveBeenCalled();
    });

    test('still cancels an active ordinary producer when D1 is unavailable', async () => {
      const testCase = await setup();
      let finish!: (_value: Awaited<ReturnType<ArenaGenerationExecutor['execute']>>) => void;
      let signal: AbortSignal | undefined;
      const pending = new Promise<Awaited<ReturnType<ArenaGenerationExecutor['execute']>>>((resolve) => { finish = resolve; });
      testCase.execute.mockImplementation(async (input) => { signal = input.signal; return pending; });
      const stream = await testCase.service.create(createRequest('request-1'));
      expect(stream.status).toBe(200);
      await vi.waitFor(() => expect(signal).toBeDefined());
      testCase.identity.mockRejectedValue(new Error('D1 unavailable'));
      const identityReads = testCase.identity.mock.calls.length;
      const response = await testCase.service.cancelRequest(testCase.request());
      expect(response.status).toBe(202);
      expect(await response.json()).toMatchObject({ generationId: 'generation-1', status: 'cancelling', cancelled: true });
      expect(testCase.identity).toHaveBeenCalledTimes(identityReads);
      expect(signal?.aborted).toBe(true);
      finish({ status: 'cancelled', code: 'USER_CANCELLED' });
      await stream.body?.cancel();
    });

    test.each([true, false])('does not abort a live strict producer (D1 match visible=%s)', async (visible) => {
      const testCase = await setup();
      let finish!: (_value: Awaited<ReturnType<ArenaGenerationExecutor['execute']>>) => void;
      let signal: AbortSignal | undefined;
      const pending = new Promise<Awaited<ReturnType<ArenaGenerationExecutor['execute']>>>((resolve) => { finish = resolve; });
      testCase.execute.mockImplementation(async (input) => { signal = input.signal; return pending; });
      const stream = await testCase.service.create(createStrictRequest('request-1'));
      expect(stream.status).toBe(200);
      await vi.waitFor(() => expect(signal).toBeDefined());
      testCase.identity.mockResolvedValue(visible ? lostStrictIdentity() : null);
      const response = await testCase.service.cancelRequest(testCase.request());
      expect([409, 503]).toContain(response.status);
      const body = await response.json();
      expect(body.status).not.toBe('finalizing');
      expect(body.cancelled).not.toBe(true);
      expect(signal?.aborted).toBe(false);
      finish({ status: 'failed', code: 'GENERATION_FAILED' });
      await stream.body?.cancel();
    });
  });

  describe('strict reservation protection after Redis loss', () => {
    const setup = (options: {
      identity?: StrictMatchIdentity;
      identityError?: boolean;
      existingTerminal?: ArenaGenerationTerminalRecord;
    } = {}) => {
      const store = new MemoryReplayStore();
      const trace: string[] = [];
      let locked = true;
      let terminal = options.existingTerminal ?? null;
      const terminalStore: ArenaGenerationTerminalStore = {
        readOwnedTerminal: vi.fn(async ({ generationId, actorKey }) => (
          actorKey === 'user:42' && terminal?.generationId === generationId ? terminal : null
        )),
        reconcileExpiredLease: vi.fn(async (input) => {
          trace.push('reconcile');
          terminal = {
            generationId: input.generationId, generationRequestId: input.generationRequestId,
            status: 'producer_lost', updatedAt: input.updatedAt, resultRef: null,
            markdown: '', reasoning: '', payloadHash: input.payloadHash,
          };
          return terminal;
        }),
      };
      const finishStrictMatch = vi.fn(async () => { trace.push('finish'); locked = false; return true; });
      const execute = vi.fn(async () => { trace.push('execute'); return { status: 'completed' as const }; });
      const readStrictMatchIdentity = vi.fn(async (generationId: string) => {
        if (options.identityError) throw new Error('D1 unavailable');
        return generationId === 'generation-1'
          ? { ...(options.identity ?? lostStrictIdentity()), status: locked ? 'locked' as const : 'finished' as const }
          : null;
      });
      const service = createService(store, {
        execute, finishStrictMatch, readStrictMatchIdentity,
        readActiveStrictMatch: vi.fn(async () => locked ? 'generation-1' : null),
      }, {
        terminalStore,
        deriveGenerationId: async ({ generationRequestId }) => generationRequestId === 'request-1' ? 'generation-1' : 'generation-2',
      });
      return { store, service, trace, terminalStore, finishStrictMatch, execute, readStrictMatchIdentity };
    };

    test('does not allow a strict request to be retried as ordinary generation after both Redis keys disappear', async () => {
      const testCase = setup();
      const response = await testCase.service.create(createRequest('request-1'));
      expect([409, 503]).toContain(response.status);
      expect(response.headers.get('X-Mahoshojo-Generation-Dispatched')).toBeNull();
      expect(testCase.readStrictMatchIdentity).toHaveBeenCalledWith('generation-1');
      expect(testCase.execute).not.toHaveBeenCalled();
      expect(testCase.finishStrictMatch).not.toHaveBeenCalled();
    });

    test('keeps the original strict request pending when both Redis keys are missing', async () => {
      const testCase = setup();
      const response = await testCase.service.create(createStrictRequest('request-1'));
      expect(response.status).toBe(503);
      expect(response.headers.get('X-Mahoshojo-Generation-Dispatched')).toBeNull();
      expect(testCase.store.states.size).toBe(0);
      expect(testCase.terminalStore.reconcileExpiredLease).not.toHaveBeenCalled();
      expect(testCase.finishStrictMatch).not.toHaveBeenCalled();
      expect(testCase.execute).not.toHaveBeenCalled();
    });

    test('keeps a new strict request pending while the old lock has no Redis lease', async () => {
      const testCase = setup();
      const response = await testCase.service.create(createStrictRequest('request-2'));
      expect(response.status).toBe(503);
      expect(response.headers.get('X-Mahoshojo-Generation-Dispatched')).toBeNull();
      expect(testCase.store.states.size).toBe(0);
      expect(testCase.terminalStore.reconcileExpiredLease).not.toHaveBeenCalled();
      expect(testCase.finishStrictMatch).not.toHaveBeenCalled();
      expect(testCase.execute).not.toHaveBeenCalled();
    });

    test.each([
      ['generation', { generationId: 'not-the-requested-generation' }],
      ['owner', { userId: 99 }],
      ['request', { generationRequestId: 'other-request' }],
      ['payload', { payloadHash: 'different-hash' }],
      ['missing request', { generationRequestId: null }],
      ['missing hash', { payloadHash: null }],
    ])('does not finish or dispatch when durable strict %s identity is invalid', async (_field, overrides) => {
      const testCase = setup({ identity: lostStrictIdentity({ payloadHash: 'payload-hash', ...overrides }) });
      await reserveStrictRunning(testCase.store);
      const response = await testCase.service.create(createStrictRequest('request-2'));
      expect(response.status).toBe(503);
      expect(testCase.terminalStore.reconcileExpiredLease).not.toHaveBeenCalled();
      expect(testCase.store.markTerminalCalls).toBe(0);
      expect(testCase.finishStrictMatch).not.toHaveBeenCalled();
      expect(testCase.execute).not.toHaveBeenCalled();
    });

    test('does not dispatch or finish when D1 identity lookup fails', async () => {
      const testCase = setup({ identityError: true });
      const response = await testCase.service.create(createRequest('request-1'));
      expect(response.status).toBe(503);
      expect(response.headers.get('X-Mahoshojo-Generation-Dispatched')).toBeNull();
      expect(testCase.terminalStore.reconcileExpiredLease).not.toHaveBeenCalled();
      expect(testCase.finishStrictMatch).not.toHaveBeenCalled();
      expect(testCase.execute).not.toHaveBeenCalled();
    });

    test.each([
      ['unconfirmed release', 'false', 'ordinary'],
      ['ambiguous release error', 'error', 'ordinary'],
      ['strict marker with a different hash', 'false', 'strict-marker'],
      ['strict hash without the marker', 'false', 'strict-hash'],
    ])('does not reconcile a conflicting ordinary reservation after %s', async (_label, releaseMode, stateVariant) => {
      const testCase = setup();
      testCase.readStrictMatchIdentity.mockRejectedValueOnce(new Error('D1 temporarily unavailable'));
      const release = vi.spyOn(testCase.store, 'releaseReservation').mockImplementation(async () => {
        if (releaseMode === 'error') throw new Error('Redis release outcome unknown');
        return { released: false };
      });

      // A previously locked strict request loses both Redis keys. A retry with
      // ordinary content creates a reservation before the D1 lookup fails.
      const response = await testCase.service.create(createRequest('request-1'));
      expect(response.status).toBe(503);
      expect(response.headers.get('X-Mahoshojo-Generation-Dispatched')).toBeNull();
      expect(release).toHaveBeenCalledOnce();
      expect(testCase.execute).not.toHaveBeenCalled();
      expect(testCase.store.states.get('generation-1')).toMatchObject({
        actorKey: 'user:42', generationRequestId: 'request-1', status: 'reserved',
        payloadHash: 'hash:{"value":"same"}', terminal: null,
      });

      // After the surviving reservation expires, D1 is reachable again. Neither
      // the ordinary hash nor a partial strict identity may produce a terminal.
      const state = testCase.store.states.get('generation-1')!;
      state.leaseExpiresAt = '2026-08-25T03:59:59.000Z';
      if (stateVariant === 'strict-marker') { state.identityCheckPending = false; state.strictRandomMatch = true; }
      if (stateVariant === 'strict-hash') { state.identityCheckPending = false; state.payloadHash = strictRequestHash; }
      const status = await testCase.service.status(new Request('https://example.test/status'), { generationId: 'generation-1' });
      expect(status.status).toBe(503);
      expect(await status.json()).toMatchObject({ code: stateVariant === 'ordinary'
        ? 'GENERATION_STATE_UNAVAILABLE' : 'GENERATION_TERMINAL_RECONCILIATION_PENDING' });
      expect(testCase.readStrictMatchIdentity).toHaveBeenCalledTimes(stateVariant === 'ordinary' ? 1 : 2);
      expect(testCase.terminalStore.reconcileExpiredLease).not.toHaveBeenCalled();
      expect(testCase.store.markTerminalCalls).toBe(0);
      expect(testCase.store.states.get('generation-1')?.terminal).toBeNull();
      expect(testCase.finishStrictMatch).not.toHaveBeenCalled();
      expect(testCase.execute).not.toHaveBeenCalled();
    });

    test('does not dispatch or finish when Redis cannot establish whether the old lease exists', async () => {
      const testCase = setup();
      vi.spyOn(testCase.store, 'readState').mockRejectedValue(new Error('Redis unavailable'));
      const response = await testCase.service.create(createStrictRequest('request-1'));
      expect(response.status).toBe(503);
      expect(response.headers.get('X-Mahoshojo-Generation-Dispatched')).toBeNull();
      expect(testCase.terminalStore.reconcileExpiredLease).not.toHaveBeenCalled();
      expect(testCase.finishStrictMatch).not.toHaveBeenCalled();
      expect(testCase.execute).not.toHaveBeenCalled();
    });

    test('does not finish the old lock when its durable terminal hash differs from the match identity', async () => {
      const testCase = setup({ existingTerminal: {
        generationId: 'generation-1', generationRequestId: 'request-1', status: 'completed',
        updatedAt: '2026-08-25T03:00:00.000Z', resultRef: null, markdown: '', reasoning: '',
        payloadHash: 'different-hash', contentAvailable: true,
      } });
      const response = await testCase.service.create(createStrictRequest('request-1'));
      expect(response.status).toBe(503);
      expect(testCase.finishStrictMatch).not.toHaveBeenCalled();
      expect(testCase.execute).not.toHaveBeenCalled();
    });
  });

  describe('reservation identity confirmation', () => {
    test('does not reap a recreated same-ID same-hash strict reservation whose identity was never confirmed', async () => {
      const store = new MemoryReplayStore();
      await reserveStrictRunning(store, '2026-08-25T04:10:00.000Z');
      store.states.get('generation-1')!.payloadHash = strictRequestHash;
      store.requests.get('user:42:request-1')!.payloadHash = strictRequestHash;
      const reserve = store.reserve.bind(store);
      vi.spyOn(store, 'reserve').mockImplementationOnce(async (input) => {
        // The original producer was read as active, then both Redis keys vanished.
        store.states.delete(input.generationId);
        store.requests.clear();
        return reserve(input);
      });
      const release = vi.spyOn(store, 'releaseReservation').mockResolvedValue({ released: false });
      const confirm = vi.spyOn(store, 'confirmIdentity');
      const finishStrictMatch = vi.fn(async () => true);
      const execute = vi.fn(async () => ({ status: 'completed' as const }));
      const terminalStore: ArenaGenerationTerminalStore = {
        readOwnedTerminal: vi.fn(async () => null),
        reconcileExpiredLease: vi.fn(async () => { throw new Error('must not reconcile unconfirmed identity'); }),
      };
      const service = createService(store, {
        execute, finishStrictMatch, readStrictMatchIdentity: vi.fn(async () => lostStrictIdentity()),
        readActiveStrictMatch: vi.fn(async () => 'generation-1'),
      }, { terminalStore });

      const response = await service.create(createStrictRequest('request-1'));
      expect(response.status).toBe(503);
      expect(response.headers.get('X-Mahoshojo-Generation-Dispatched')).toBeNull();
      expect(release).toHaveBeenCalledOnce();
      expect(confirm).not.toHaveBeenCalled();
      expect(store.states.get('generation-1')).toMatchObject({
        identityCheckPending: true, strictRandomMatch: true, payloadHash: strictRequestHash,
        generationRequestId: 'request-1', status: 'reserved', terminal: null,
      });

      store.states.get('generation-1')!.leaseExpiresAt = '2026-08-25T03:59:59.000Z';
      const status = await service.status(new Request('https://example.test/status'), { generationId: 'generation-1' });
      expect(status.status).toBe(503);
      expect(terminalStore.reconcileExpiredLease).not.toHaveBeenCalled();
      expect(store.markTerminalCalls).toBe(0);
      expect(finishStrictMatch).not.toHaveBeenCalled();
      expect(execute).not.toHaveBeenCalled();
    });

    test('confirms the reserved identity atomically before dispatch', async () => {
      const store = new MemoryReplayStore();
      const trace: string[] = [];
      let pendingBeforeConfirm: boolean | undefined;
      let pendingAtDispatch: boolean | undefined;
      const confirmOriginal = store.confirmIdentity.bind(store);
      const confirm = vi.spyOn(store, 'confirmIdentity').mockImplementation(async (input) => {
        trace.push('confirm');
        pendingBeforeConfirm = store.states.get(input.generationId)?.identityCheckPending;
        return confirmOriginal(input);
      });
      const execute = vi.fn(async () => {
        trace.push('execute');
        pendingAtDispatch = store.states.get('generation-1')?.identityCheckPending;
        return { status: 'completed' as const };
      });
      const service = createService(store, {
        execute,
        finishStrictMatch: vi.fn(async () => true),
        readActiveStrictMatch: vi.fn(async () => null),
        readStrictMatchIdentity: vi.fn(async () => { trace.push('identity'); return null; }),
      }, { terminalStore: { readOwnedTerminal: vi.fn(async () => { trace.push('terminal-not-found'); return null; }) } });

      const response = await service.create(createStrictRequest('request-1'));
      expect(response.status).toBe(200);
      await response.text();
      expect(confirm).toHaveBeenCalledOnce();
      expect(execute).toHaveBeenCalledOnce();
      expect(pendingBeforeConfirm).toBe(true);
      expect(pendingAtDispatch).toBe(false);
      expect(trace.slice(0, 4)).toEqual(['identity', 'terminal-not-found', 'confirm', 'execute']);
    });

    test.each([
      ['terminal pending', 'pending', 'false'],
      ['terminal pending with ambiguous release', 'pending', 'error'],
      ['terminal lookup error', 'error', 'false'],
      ['terminal lookup error with ambiguous release', 'error', 'error'],
    ])('keeps the admission fenced after %s and unsuccessful reservation release', async (_label, lookup, releaseMode) => {
      const store = new MemoryReplayStore();
      const confirm = vi.spyOn(store, 'confirmIdentity');
      const release = vi.spyOn(store, 'releaseReservation').mockImplementation(async () => {
        if (releaseMode === 'error') throw new Error('Redis release outcome unknown');
        return { released: false };
      });
      const execute = vi.fn(async () => ({ status: 'completed' as const }));
      const finishStrictMatch = vi.fn(async () => true);
      const terminalStore: ArenaGenerationTerminalStore = {
        readOwnedTerminal: vi.fn(async () => null),
        inspectOwnedFinalization: vi.fn(async () => {
          if (lookup === 'error') throw new Error('D1 terminal lookup unavailable');
          return { kind: 'pending' as const, payloadHash: strictRequestHash };
        }),
        reconcileExpiredLease: vi.fn(async () => { throw new Error('must not reconcile unconfirmed identity'); }),
      };
      const service = createService(store, {
        execute, finishStrictMatch, readActiveStrictMatch: vi.fn(async () => null),
        readStrictMatchIdentity: vi.fn(async () => null),
      }, { terminalStore });

      const response = await service.create(createStrictRequest('request-1'));
      expect(response.status).toBe(503);
      expect(response.headers.get('X-Mahoshojo-Generation-Dispatched')).toBeNull();
      expect(release).toHaveBeenCalledOnce();
      expect(confirm).not.toHaveBeenCalled();
      expect(execute).not.toHaveBeenCalled();
      expect(store.states.get('generation-1')).toMatchObject({ identityCheckPending: true, status: 'reserved', terminal: null });

      store.states.get('generation-1')!.leaseExpiresAt = '2026-08-25T03:59:59.000Z';
      const status = await service.status(new Request('https://example.test/status'), { generationId: 'generation-1' });
      expect(status.status).toBe(503);
      expect(terminalStore.reconcileExpiredLease).not.toHaveBeenCalled();
      expect(store.markTerminalCalls).toBe(0);
      expect(finishStrictMatch).not.toHaveBeenCalled();
      expect(execute).not.toHaveBeenCalled();
    });

    test.each([true, false])('replays a confirmed durable terminal without confirming or dispatching (release=%s)', async (releaseSucceeds) => {
      const store = new MemoryReplayStore();
      const confirm = vi.spyOn(store, 'confirmIdentity');
      const originalRelease = store.releaseReservation.bind(store);
      const release = vi.spyOn(store, 'releaseReservation').mockImplementation(async (input) => (
        releaseSucceeds ? originalRelease(input) : { released: false }
      ));
      const execute = vi.fn(async () => ({ status: 'completed' as const }));
      const finishStrictMatch = vi.fn(async () => true);
      const terminal: ArenaGenerationTerminalRecord = {
        generationId: 'generation-1', generationRequestId: 'request-1', status: 'completed',
        updatedAt: '2026-08-25T03:00:00.000Z', resultRef: 'r2:finished',
        markdown: '原有已完成战报', reasoning: '', payloadHash: strictRequestHash, contentAvailable: true,
      };
      const terminalStore: ArenaGenerationTerminalStore = {
        readOwnedTerminal: vi.fn(async () => terminal),
        inspectOwnedFinalization: vi.fn(async () => ({ kind: 'terminal' as const, terminal })),
        reconcileExpiredLease: vi.fn(async () => { throw new Error('must not reconcile durable terminal'); }),
      };
      const service = createService(store, {
        execute, finishStrictMatch, readActiveStrictMatch: vi.fn(async () => null),
        readStrictMatchIdentity: vi.fn(async () => lostStrictIdentity({ status: 'finished' })),
      }, { terminalStore });

      const response = await service.create(createStrictRequest('request-1'));
      expect(response.status).toBe(200);
      expect(response.headers.get('X-Mahoshojo-Generation-Dispatched')).toBeNull();
      const body = await response.text();
      expect(body).toContain('原有已完成战报');
      expect(body).toContain('event: done');
      expect(release).toHaveBeenCalledOnce();
      expect(confirm).not.toHaveBeenCalled();
      expect(execute).not.toHaveBeenCalled();
      expect(terminalStore.reconcileExpiredLease).not.toHaveBeenCalled();
      expect(store.markTerminalCalls).toBe(0);
      if (releaseSucceeds) expect(store.states.has('generation-1')).toBe(false);
      else expect(store.states.get('generation-1')).toMatchObject({ identityCheckPending: true, status: 'reserved' });
    });

    test.each(['fenced', 'unknown outcome', 'expired lease'])(
      'does not dispatch or reconcile after %s identity confirmation', async (failure) => {
        const store = new MemoryReplayStore();
        let currentTime = new Date('2026-08-25T04:00:00.000Z');
        const confirm = vi.spyOn(store, 'confirmIdentity');
        if (failure === 'unknown outcome') confirm.mockRejectedValue(new Error('Redis confirmation outcome unknown'));
        const execute = vi.fn(async () => ({ status: 'completed' as const }));
        const finishStrictMatch = vi.fn(async () => true);
        const terminalStore: ArenaGenerationTerminalStore = {
          readOwnedTerminal: vi.fn(async () => null),
          reconcileExpiredLease: vi.fn(async () => { throw new Error('must not reconcile unconfirmed identity'); }),
        };
        const service = createService(store, {
          execute, finishStrictMatch, readActiveStrictMatch: vi.fn(async () => null),
          readStrictMatchIdentity: vi.fn(async () => {
            if (failure === 'fenced') store.states.get('generation-1')!.producerToken = 'other-producer';
            if (failure === 'expired lease') currentTime = new Date('2026-08-25T04:01:00.000Z');
            return null;
          }),
        }, { terminalStore, leaseDurationMs: 10, now: () => currentTime });

        const response = await service.create(createStrictRequest('request-1'));
        expect(response.status).toBe(503);
        expect(response.headers.get('X-Mahoshojo-Generation-Dispatched')).toBeNull();
        expect(confirm).toHaveBeenCalledOnce();
        if (failure === 'expired lease') expect(confirm.mock.calls[0]![0].now).toBe('2026-08-25T04:01:00.000Z');
        expect(store.states.get('generation-1')).toMatchObject({ identityCheckPending: true, status: 'reserved', terminal: null });
        expect(execute).not.toHaveBeenCalled();
        currentTime = new Date('2026-08-25T04:02:00.000Z');
        const status = await service.status(new Request('https://example.test/status'), { generationId: 'generation-1' });
        expect(status.status).toBe(503);
        expect(terminalStore.reconcileExpiredLease).not.toHaveBeenCalled();
        expect(store.markTerminalCalls).toBe(0);
        expect(finishStrictMatch).not.toHaveBeenCalled();
      },
    );
  });

  describe('strict match lock follows trusted terminal evidence', () => {
    test('finishes the lock only after a successful producer has committed a terminal', async () => {
      const store = new MemoryReplayStore();
      let durableTerminal: ArenaGenerationTerminalRecord | null = null;
      const terminalStore: ArenaGenerationTerminalStore = {
        readOwnedTerminal: vi.fn(async () => durableTerminal),
      };
      const observedStatuses: string[] = [];
      const finishStrictMatch = vi.fn(async () => {
        observedStatuses.push(store.states.get('generation-1')?.status ?? 'missing');
        return true;
      });
      const execute = vi.fn(async (input: Parameters<ArenaGenerationExecutor['execute']>[0]) => {
        await input.claimFinalization({ status: 'completed' });
        durableTerminal = {
          generationId: input.generationId, generationRequestId: input.generationRequestId,
          status: 'completed', updatedAt: '2026-08-25T04:00:00.000Z', resultRef: null,
          markdown: '', reasoning: '', payloadHash: input.payloadHash, contentAvailable: true,
        };
        return { status: 'completed' as const };
      });
      const service = createService(store, { execute, finishStrictMatch, readActiveStrictMatch: async () => null }, { terminalStore });

      const response = await service.create(createStrictRequest('request-1'));
      expect(response.status).toBe(200);
      await response.text();
      await vi.waitFor(() => expect(finishStrictMatch).toHaveBeenCalledWith('generation-1', { userId: 42, generationRequestId: 'request-1', payloadHash: strictRequestHash }));
      expect(observedStatuses).toEqual(['completed']);
      expect(execute).toHaveBeenCalledOnce();
    });

    test('does not finish the lock when durable finalization is still pending', async () => {
      const store = new MemoryReplayStore();
      const finishStrictMatch = vi.fn(async () => true);
      const execute = vi.fn(async (input: Parameters<ArenaGenerationExecutor['execute']>[0]) => {
        await input.claimFinalization({ status: 'completed' });
        throw new ArenaGenerationFinalizationPendingError(new Error('D1 unavailable'));
      });
      const terminalStore: ArenaGenerationTerminalStore = {
        readOwnedTerminal: vi.fn(async () => null),
        inspectOwnedFinalization: vi.fn()
          .mockResolvedValueOnce({ kind: 'not-found' as const })
          .mockResolvedValue({ kind: 'pending' as const, payloadHash: null }),
      };
      const service = createService(store, { execute, finishStrictMatch, readActiveStrictMatch: async () => null }, { terminalStore });

      const response = await service.create(createStrictRequest('request-1'));
      await vi.waitFor(() => {
        expect(store.events.get('generation-1')).toContainEqual(expect.objectContaining({
          type: 'telemetry', data: { errorClass: 'ArenaGenerationFinalizationPendingError' },
        }));
      });
      await response.body?.cancel();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(store.states.get('generation-1')).toMatchObject({ status: 'finalizing', terminal: null });
      expect(finishStrictMatch).not.toHaveBeenCalled();
    });

    test('does not finish the lock when markRunning has fenced the original producer', async () => {
      const store = new MemoryReplayStore();
      vi.spyOn(store, 'markRunning').mockImplementation(async (input) => {
        const state = store.states.get(input.generationId)!;
        store.states.set(input.generationId, { ...state, producerToken: 'new-owner-token' });
        return { owned: false, cancelRequested: false };
      });
      const finishStrictMatch = vi.fn(async () => true);
      const execute = vi.fn(async () => ({ status: 'completed' as const }));
      const service = createService(store, { execute, finishStrictMatch, readActiveStrictMatch: async () => null }, {
        terminalStore: { readOwnedTerminal: vi.fn(async () => null) },
      });

      const response = await service.create(createStrictRequest('request-1'));
      expect(response.status).toBe(503);
      expect(execute).not.toHaveBeenCalled();
      expect(finishStrictMatch).not.toHaveBeenCalled();
    });

    test('does not finish a pre-dispatch match if reservation release lost ownership', async () => {
      const store = new MemoryReplayStore();
      const releaseReservation = vi.spyOn(store, 'releaseReservation').mockResolvedValue({ released: false });
      const finishStrictMatch = vi.fn(async () => true);
      const execute = vi.fn(async () => ({ status: 'completed' as const }));
      const service = createService(store, {
        materializationVersion: 'test-materialization-v1',
        preflight: vi.fn(async ({ payload }) => ({ semanticPayload: payload, materializationPayload: payload })),
        materialize: vi.fn(async () => Response.json({ code: 'SAFETY_REJECTED' }, { status: 409 })),
        execute,
        finishStrictMatch,
        readActiveStrictMatch: async () => null,
      }, { terminalStore: { readOwnedTerminal: vi.fn(async () => null) } });

      const response = await service.create(createStrictRequest('request-1'));
      expect(response.status).toBe(409);
      expect(execute).not.toHaveBeenCalled();
      expect(finishStrictMatch).not.toHaveBeenCalled();
      expect(releaseReservation).not.toHaveBeenCalled();
      expect(store.states.get('generation-1')).toMatchObject({ status: 'reserved', terminal: null });
    });

    test('keeps a pre-dispatch match locked until lease recovery commits a trusted terminal', async () => {
      const store = new MemoryReplayStore();
      let currentTime = new Date('2026-08-25T04:00:00.000Z');
      let durableTerminal: ArenaGenerationTerminalRecord | null = null;
      const finishStrictMatch = vi.fn(async () => true);
      const execute = vi.fn(async () => ({ status: 'completed' as const }));
      const terminalStore: ArenaGenerationTerminalStore = {
        readOwnedTerminal: vi.fn(async () => durableTerminal),
        reconcileExpiredLease: vi.fn(async (input) => {
          durableTerminal = {
            generationId: input.generationId, generationRequestId: input.generationRequestId,
            status: 'producer_lost', updatedAt: input.updatedAt, resultRef: null,
            markdown: '', reasoning: '', payloadHash: input.payloadHash,
          };
          return durableTerminal;
        }),
      };
      const service = createService(store, {
        materializationVersion: 'test-materialization-v1',
        preflight: vi.fn(async ({ payload }) => ({ semanticPayload: payload, materializationPayload: payload })),
        materialize: vi.fn(async () => Response.json({ code: 'SAFETY_REJECTED' }, { status: 409 })),
        execute,
        finishStrictMatch,
        readActiveStrictMatch: async () => null,
      }, { terminalStore, leaseDurationMs: 10, now: () => currentTime });

      const response = await service.create(createStrictRequest('request-1'));
      expect(response.status).toBe(409);
      expect(execute).not.toHaveBeenCalled();
      expect(finishStrictMatch).not.toHaveBeenCalled();
      expect(store.states.get('generation-1')).toMatchObject({ status: 'reserved', terminal: null });
      currentTime = new Date('2026-08-25T04:01:00.000Z');
      const status = await service.status(new Request('https://example.test/status'), { generationId: 'generation-1' });
      expect(status.status).toBe(200);
      expect(store.states.get('generation-1')).toMatchObject({ status: 'producer_lost', terminal: { status: 'producer_lost' } });
      expect(finishStrictMatch).toHaveBeenCalledWith('generation-1', {
        userId: 42, generationRequestId: 'request-1', payloadHash: store.states.get('generation-1')?.payloadHash,
      });
    });

    test('reaps an expired owner-bound producer and retries a failed lock finish on later owner status', async () => {
      const store = new MemoryReplayStore();
      await reserveStrictRunning(store);
      let durableTerminal: ArenaGenerationTerminalRecord | null = null;
      const terminalStore: ArenaGenerationTerminalStore = {
        readOwnedTerminal: vi.fn(async ({ actorKey }) => actorKey === 'user:42' ? durableTerminal : null),
        reconcileExpiredLease: vi.fn(async (input) => {
          durableTerminal = {
            generationId: input.generationId, generationRequestId: input.generationRequestId,
            status: 'producer_lost', updatedAt: input.updatedAt, resultRef: null,
            markdown: '', reasoning: '', payloadHash: input.payloadHash,
          };
          return durableTerminal;
        }),
      };
      const execute = vi.fn(async () => ({ status: 'completed' as const }));
      const finishStrictMatch = vi.fn()
        .mockRejectedValueOnce(new Error('D1 temporarily unavailable'))
        .mockResolvedValue(true);
      const executor = { execute, finishStrictMatch };
      const outsider = createService(store, executor, { terminalStore, actorKey: 'user:99' });
      const owner = createService(store, executor, { terminalStore });

      const foreignStatus = await outsider.status(new Request('https://example.test/status'), { generationId: 'generation-1' });
      expect(foreignStatus.status).toBe(404);
      expect(finishStrictMatch).not.toHaveBeenCalled();
      const first = await owner.status(new Request('https://example.test/status'), { generationId: 'generation-1' });
      expect([200, 503]).toContain(first.status);
      expect(terminalStore.reconcileExpiredLease).toHaveBeenCalledOnce();
      expect(store.states.get('generation-1')).toMatchObject({ status: 'producer_lost', terminal: { status: 'producer_lost' } });
      expect(finishStrictMatch).toHaveBeenCalledWith('generation-1', { userId: 42, generationRequestId: 'request-1', payloadHash: 'payload-hash' });
      const attempts = finishStrictMatch.mock.calls.length;

      const retry = await owner.status(new Request('https://example.test/status'), { generationId: 'generation-1' });
      expect(retry.status).toBe(200);
      expect(finishStrictMatch.mock.calls.length).toBeGreaterThan(attempts);
      expect(execute).not.toHaveBeenCalled();
    });

    test('keeps an expired completed intent locked while durable finalization remains pending', async () => {
      const store = new MemoryReplayStore();
      await reserveStrictRunning(store);
      await store.claimFinalization({
        generationId: 'generation-1', producerToken: 'producer-token-1',
        now: '2026-08-25T03:00:00.000Z', leaseExpiresAt: '2026-08-25T03:01:00.000Z',
        terminal: { status: 'completed' },
      });
      const finishStrictMatch = vi.fn(async () => true);
      const terminalStore: ArenaGenerationTerminalStore = {
        readOwnedTerminal: vi.fn(async () => null),
        inspectOwnedFinalization: vi.fn(async () => ({ kind: 'pending' as const, payloadHash: 'payload-hash' })),
        reconcileExpiredLease: vi.fn(async () => { throw new Error('must not reap completed intent'); }),
      };
      const service = createService(store, { execute: vi.fn(async () => ({ status: 'completed' as const })), finishStrictMatch }, { terminalStore });

      const response = await service.status(new Request('https://example.test/status'), { generationId: 'generation-1' });
      expect(response.status).toBe(503);
      expect(terminalStore.reconcileExpiredLease).not.toHaveBeenCalled();
      expect(finishStrictMatch).not.toHaveBeenCalled();
      expect(store.states.get('generation-1')).toMatchObject({ status: 'finalizing', terminal: null });
    });

    test('does not finish the lock when an expired producer terminal cannot be committed', async () => {
      const store = new MemoryReplayStore();
      await reserveStrictRunning(store);
      vi.spyOn(store, 'markTerminal').mockRejectedValue(new Error('Redis terminal unavailable'));
      const finishStrictMatch = vi.fn(async () => true);
      const terminalStore: ArenaGenerationTerminalStore = {
        readOwnedTerminal: vi.fn(async () => null),
        reconcileExpiredLease: vi.fn(async (input) => ({
          generationId: input.generationId, generationRequestId: input.generationRequestId,
          status: 'producer_lost' as const, updatedAt: input.updatedAt, resultRef: null,
          markdown: '', reasoning: '', payloadHash: input.payloadHash,
        })),
      };
      const service = createService(store, { execute: vi.fn(async () => ({ status: 'completed' as const })), finishStrictMatch }, { terminalStore });

      const response = await service.status(new Request('https://example.test/status'), { generationId: 'generation-1' });
      expect(response.status).toBe(503);
      expect(finishStrictMatch).not.toHaveBeenCalled();
    });

    test('does not finish an expired lock from a durable terminal with mismatched request identity', async () => {
      const store = new MemoryReplayStore();
      await reserveStrictRunning(store);
      const finishStrictMatch = vi.fn(async () => true);
      const terminalStore: ArenaGenerationTerminalStore = {
        readOwnedTerminal: vi.fn(async () => null),
        reconcileExpiredLease: vi.fn(async (input) => ({
          generationId: input.generationId, generationRequestId: 'request-from-another-generation',
          status: 'producer_lost' as const, updatedAt: input.updatedAt, resultRef: null,
          markdown: '', reasoning: '', payloadHash: input.payloadHash,
        })),
      };
      const service = createService(store, { execute: vi.fn(async () => ({ status: 'completed' as const })), finishStrictMatch }, { terminalStore });

      const response = await service.status(new Request('https://example.test/status'), { generationId: 'generation-1' });
      expect(response.status).toBe(503);
      expect(finishStrictMatch).not.toHaveBeenCalled();
      expect(store.states.get('generation-1')?.terminal).toBeNull();
    });

    test('rejects a new strict create while an earlier lock has a live producer', async () => {
      const store = new MemoryReplayStore();
      await reserveStrictRunning(store, '2026-08-25T04:10:00.000Z', 'previous-generation', 'previous-request');
      const finishStrictMatch = vi.fn(async () => true);
      const execute = vi.fn(async () => ({ status: 'completed' as const }));
      const service = createService(store, {
        execute, finishStrictMatch, readActiveStrictMatch: vi.fn(async () => 'previous-generation'),
      }, { terminalStore: { readOwnedTerminal: vi.fn(async () => null) } });

      const response = await service.create(createStrictRequest('request-new'));
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: 'STRICT_MATCH_ACTIVE' });
      expect(execute).not.toHaveBeenCalled();
      expect(finishStrictMatch).not.toHaveBeenCalled();
      expect(store.states.get('previous-generation')).toMatchObject({ status: 'running', terminal: null });
    });

    test('reconciles an expired earlier lock before dispatching a new strict generation', async () => {
      const store = new MemoryReplayStore();
      await reserveStrictRunning(store, '2026-08-25T03:01:00.000Z', 'previous-generation', 'previous-request');
      const terminals = new Map<string, ArenaGenerationTerminalRecord>();
      const terminalStore: ArenaGenerationTerminalStore = {
        readOwnedTerminal: vi.fn(async ({ generationId }) => terminals.get(generationId) ?? null),
        reconcileExpiredLease: vi.fn(async (input) => {
          const terminal: ArenaGenerationTerminalRecord = {
            generationId: input.generationId, generationRequestId: input.generationRequestId,
            status: 'producer_lost', updatedAt: input.updatedAt, resultRef: null,
            markdown: '', reasoning: '', payloadHash: input.payloadHash,
          };
          terminals.set(input.generationId, terminal);
          return terminal;
        }),
      };
      const lifecycle: string[] = [];
      const finishStrictMatch = vi.fn(async (generationId: string) => {
        lifecycle.push(`finish:${generationId}:${store.states.get(generationId)?.status}`);
        return true;
      });
      const execute = vi.fn(async (input: Parameters<ArenaGenerationExecutor['execute']>[0]) => {
        lifecycle.push(`execute:${input.generationId}`);
        await input.claimFinalization({ status: 'completed' });
        terminals.set(input.generationId, {
          generationId: input.generationId, generationRequestId: input.generationRequestId,
          status: 'completed', updatedAt: '2026-08-25T04:00:00.000Z', resultRef: null,
          markdown: '', reasoning: '', payloadHash: input.payloadHash, contentAvailable: true,
        });
        return { status: 'completed' as const };
      });
      const service = createService(store, {
        execute, finishStrictMatch, readActiveStrictMatch: vi.fn(async () => 'previous-generation'),
      }, { terminalStore });

      const response = await service.create(createStrictRequest('request-new'));
      expect(response.status).toBe(200);
      await response.text();
      expect(terminalStore.reconcileExpiredLease).toHaveBeenCalledOnce();
      expect(finishStrictMatch).toHaveBeenCalledWith('previous-generation', { userId: 42, generationRequestId: 'previous-request', payloadHash: 'payload-hash' });
      expect(lifecycle.indexOf('finish:previous-generation:producer_lost')).toBeGreaterThanOrEqual(0);
      expect(lifecycle.indexOf('finish:previous-generation:producer_lost')).toBeLessThan(lifecycle.indexOf('execute:generation-1'));
      expect(execute).toHaveBeenCalledOnce();
    });

    test('fails strict create closed when active lock ownership or storage is uncertain', async () => {
      const store = new MemoryReplayStore();
      await reserveStrictRunning(store, '2026-08-25T04:10:00.000Z', 'previous-generation', 'previous-request');
      const finishStrictMatch = vi.fn(async () => true);
      const execute = vi.fn(async () => ({ status: 'completed' as const }));
      const terminalStore: ArenaGenerationTerminalStore = { readOwnedTerminal: vi.fn(async () => null) };
      const wrongOwner = createService(store, {
        execute, finishStrictMatch, readActiveStrictMatch: vi.fn(async () => 'previous-generation'),
      }, { terminalStore, actorKey: 'user:99' });
      const unavailable = createService(store, {
        execute, finishStrictMatch, readActiveStrictMatch: vi.fn(async () => { throw new Error('D1 unavailable'); }),
      }, { terminalStore });

      for (const service of [wrongOwner, unavailable]) {
        const response = await service.create(createStrictRequest('request-new'));
        expect(response.status).toBe(503);
      }
      expect(finishStrictMatch).not.toHaveBeenCalled();
      expect(execute).not.toHaveBeenCalled();
    });

    test.each(['D1 active-lock read', 'Redis state read', 'expired-lease reconciliation'])(
      'does not claim a running strict request was undispatched when %s fails', async (failure) => {
        const store = new MemoryReplayStore();
        await reserveStrictRunning(store, failure === 'expired-lease reconciliation'
          ? '2026-08-25T03:01:00.000Z' : '2026-08-25T04:10:00.000Z');
        if (failure === 'Redis state read') vi.spyOn(store, 'readState').mockRejectedValue(new Error('Redis unavailable'));
        const finishStrictMatch = vi.fn(async () => true);
        const execute = vi.fn(async () => ({ status: 'completed' as const }));
        const terminalStore: ArenaGenerationTerminalStore = {
          readOwnedTerminal: vi.fn(async () => null),
          reconcileExpiredLease: vi.fn(async () => { throw new Error('D1 reconciliation unavailable'); }),
        };
        const service = createService(store, {
          execute, finishStrictMatch,
          readActiveStrictMatch: vi.fn(async () => {
            if (failure === 'D1 active-lock read') throw new Error('D1 unavailable');
            return 'generation-1';
          }),
        }, { terminalStore });

        const response = await service.create(createStrictRequest('request-1'));
        expect(response.status).toBe(503);
        expect(response.headers.get('X-Mahoshojo-Generation-Dispatched')).toBeNull();
        expect(finishStrictMatch).not.toHaveBeenCalled();
        expect(execute).not.toHaveBeenCalled();
      },
    );

    test.each([true, false])('does not redispatch a recreated live strict reservation when release=%s', async (releaseSucceeds) => {
      const store = new MemoryReplayStore();
      await reserveStrictRunning(store, '2026-08-25T04:10:00.000Z');
      const reserve = store.reserve.bind(store);
      vi.spyOn(store, 'reserve').mockImplementationOnce(async (input) => {
        // Simulate expiration after the prior state was read and before reserve.
        store.states.delete(input.generationId);
        store.requests.clear();
        return reserve(input);
      });
      const release = store.releaseReservation.bind(store);
      const releaseReservation = vi.spyOn(store, 'releaseReservation').mockImplementation(async (input) => (
        releaseSucceeds ? release(input) : { released: false }
      ));
      const finishStrictMatch = vi.fn(async () => true);
      const execute = vi.fn(async () => ({ status: 'completed' as const }));
      const service = createService(store, {
        execute, finishStrictMatch, readActiveStrictMatch: vi.fn(async () => 'generation-1'),
      }, { terminalStore: { readOwnedTerminal: vi.fn(async () => null) } });

      const response = await service.create(createStrictRequest('request-1'));
      expect(response.status).toBe(503);
      expect(response.headers.get('X-Mahoshojo-Generation-Dispatched')).toBeNull();
      expect(await response.json()).toMatchObject({ code: 'STRICT_MATCH_RECOVERY_PENDING' });
      expect(releaseReservation).toHaveBeenCalledOnce();
      expect(finishStrictMatch).not.toHaveBeenCalled();
      expect(execute).not.toHaveBeenCalled();
    });
  });

  test('preserves package artifact for live, retained and durable snapshot replay without redispatch', async () => {
    const webPackage = {
      packageRef: { id: 'test.fixture', version: '1.0.0', digest: `sha256:${'a'.repeat(64)}` },
      targetPath: 'data/report.json', targetMediaType: 'application/json' as const, generatedDigest: `sha256:${'b'.repeat(64)}`,
    };
    const content = ' {"title":"测试","scenes":[{"text":"故事"}]}\n';
    const execute = vi.fn(async ({ emit }) => {
      await emit({ type: 'markdown', data: { chunk: content } });
      return { status: 'completed' as const, resultRef: 'r2:package', webPackage };
    });
    const service = createService(new MemoryReplayStore(), { execute });
    const live = await service.create(createRequest('request-package'));
    const liveText = await live.text();
    const retained = await service.create(createRequest('request-package'));
    for (const body of [liveText, await retained.text()]) {
      expect(body).toContain(JSON.stringify(webPackage));
      expect(body).toContain('event: done');
    }
    expect(execute).toHaveBeenCalledOnce();

    const unavailable = new MemoryReplayStore();
    unavailable.reserveUnavailable = true;
    const readOwnedTerminal = vi.fn(async () => ({
      generationId: 'generation-1', generationRequestId: 'request-package', status: 'completed' as const,
      updatedAt: '2026-08-25T04:00:00.000Z', resultRef: 'r2:package', markdown: content, reasoning: '',
      payloadHash: 'hash:{"value":"same"}', contentAvailable: true, webPackage,
    }));
    const fallbackService = createService(unavailable, { execute }, { terminalStore: { readOwnedTerminal } });
    const fallback = await fallbackService.create(createRequest('request-package'));
    expect(fallback.status).toBe(200);
    const fallbackText = await fallback.text();
    expect(fallbackText).toContain(JSON.stringify(webPackage));
    expect(fallbackText).toContain('event: snapshot');
    expect(execute).toHaveBeenCalledOnce();
  });

  test('dispatch readiness requires D1/signing but does not require an archive object store', () => {
    expect(isArenaGenerationDispatchReady({
      d1Available: true,
      signatureSecret: 'x'.repeat(32),
      finalizationBridgeReady: true,
    })).toBe(true);
    expect(isArenaGenerationDispatchReady({
      d1Available: false,
      signatureSecret: 'x'.repeat(32),
      finalizationBridgeReady: true,
    })).toBe(false);
  });
  test('trusted parsed seam does not consume or parse the request body again', async () => {
    const prepare = vi.fn(async ({ payload, actorKey }) => {
      expect(payload).toEqual({ value: 'already-parsed' });
      expect(actorKey).toBe('user:42');
      return Response.json({ code: 'TEST_STOP' }, { status: 409 });
    });
    const service = createService(new MemoryReplayStore(), {
      prepare,
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    });
    const request = new Request('https://example.test/api/arena/generate-stream', {
      method: 'POST',
      headers: { Authorization: 'Bearer test-actor' },
      body: 'this body must remain unread',
    });

    const response = await service.createParsedSubscription(request, {
      generationRequestId: 'request-parsed-seam',
      payload: { value: 'already-parsed' },
      bodyBytes: 128,
    });

    expect(response).toBeInstanceOf(Response);
    expect((response as Response).status).toBe(409);
    expect(request.bodyUsed).toBe(false);
    expect(prepare).toHaveBeenCalledTimes(1);
  });

  test('rejects signed PVP actors without process-local Room context before preflight', async () => {
    const resolveCreateActor = vi.fn(async ({ generationRequestId, payload }) => {
      expect(generationRequestId).toBe('request-operation-actor');
      expect(payload).toEqual({ roomId: 'room-1' });
      return { actorKey: 'pvp-room:room-1' };
    });
    const prepare = vi.fn(async ({ actorKey }) => {
      expect(actorKey).toBe('pvp-room:room-1');
      return Response.json({ code: 'TEST_STOP' }, { status: 409 });
    });
    const service = createArenaGenerationService({
      store: new MemoryReplayStore(),
      executor: {
        prepare,
        execute: vi.fn(async () => ({ status: 'completed' as const })),
      },
      resolveActor: async () => ({ actorKey: 'user:42' }),
      resolveCreateActor,
      deriveGenerationId: async () => 'generation-1',
      now: () => new Date('2026-08-25T04:00:00.000Z'),
      hashPayload: async (payload) => `hash:${JSON.stringify(payload)}`,
    });

    const response = await service.createSubscription(new Request(
      'https://example.test/api/arena/generate-stream',
      {
        method: 'POST',
        body: JSON.stringify({
          generationRequestId: 'request-operation-actor',
          roomId: 'room-1',
        }),
      },
    ));

    expect(response).toBeInstanceOf(Response);
    expect((response as Response).status).toBe(403);
    expect(resolveCreateActor).toHaveBeenCalledTimes(1);
    expect(prepare).not.toHaveBeenCalled();
  });

  test('相邻 materialization version 保持 authenticated authority 读写兼容', async () => {
    const createVersionedRequest = (payload: Record<string, unknown>) => new Request(
      'https://example.test/api/arena/generate-stream',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer version-skew-actor',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ generationRequestId: 'request-version-skew', ...payload }),
      },
    );
    const canonicalPreflight = async ({ payload }: { payload: Record<string, unknown> }) => ({
      semanticPayload: { value: payload.value ?? payload.legacyValue },
      materializationPayload: payload,
    });
    const runAuthorityRead = async (
      materializationVersion: string,
      payload: Record<string, unknown>,
    ) => {
      const store = new MemoryReplayStore();
      store.reserveUnavailable = true;
      const readOwnedTerminal = vi.fn(async () => ({
        generationId: 'generation-1',
        generationRequestId: 'request-version-skew',
        status: 'completed' as const,
        updatedAt: '2026-08-25T04:00:00.000Z',
        resultRef: 'r2:version-skew-terminal',
        markdown: 'version-compatible-terminal',
        reasoning: '',
        payloadHash: 'hash:{"value":"same"}',
        contentAvailable: true,
      }));
      const execute = vi.fn(async () => ({ status: 'completed' as const }));
      const service = createService(store, {
        materializationVersion,
        preflight: canonicalPreflight,
        materialize: vi.fn(),
        execute,
      }, {
        actorResponseHeaders: { 'X-Mahoshojo-Generation-Actor-Token': 'signed-actor' },
        terminalStore: { readOwnedTerminal },
      });
      const response = await service.create(createVersionedRequest(payload));
      return {
        actorHeader: response.headers.get('x-mahoshojo-generation-actor-token'),
        body: await response.text(),
        execute,
        readOwnedTerminal,
        status: response.status,
      };
    };

    const [legacyRead, currentRead] = await Promise.all([
      runAuthorityRead('g25e1-v1', { legacyValue: 'same' }),
      runAuthorityRead('g25e1-v2', { value: 'same', optionalExpandedField: 'ignored-by-v1' }),
    ]);
    for (const result of [legacyRead, currentRead]) {
      expect(result.status).toBe(200);
      expect(result.actorHeader).toBe('signed-actor');
      expect(result.body).toContain('version-compatible-terminal');
      expect(result.readOwnedTerminal).toHaveBeenCalledWith({
        actorKey: 'user:42',
        generationId: 'generation-1',
      });
      expect(result.execute).not.toHaveBeenCalled();
    }

    const runAuthorityWrite = async (payload: Record<string, unknown>) => {
      const authorityWrites: Array<Record<string, unknown>> = [];
      const service = createService(new MemoryReplayStore(), {
        materializationVersion: 'g25e1-v2',
        preflight: async ({ actorKey, generationRequestId, payload: input }) => ({
          kind: 'auditable-rejection' as const,
          actorKey,
          generationRequestId,
          response: Response.json({ error: 'version-compatible-rejection' }, { status: 400 }),
          code: 'ARENA_VERSION_COMPATIBILITY_REJECTED',
          stage: 'payload-validation',
          fingerprintPayload: { value: input.value ?? input.legacyValue },
          audit: {
            endpoint: 'api/arena/generate-stream',
            generationMode: 'stream' as const,
            startedAt: '2026-08-25T04:00:00.000Z',
            mode: 'classic',
            pvpContext: {
              roomId: 'version-skew-room',
              matchId: 'version-skew-match',
              roundId: 'version-skew-round',
            },
          },
        }),
        materialize: vi.fn(),
        execute: vi.fn(async () => ({ status: 'completed' as const })),
      }, {
        rejectedTerminalRecorder: {
          record: vi.fn(async (input) => {
            authorityWrites.push({
              actorKey: input.actorKey,
              code: input.code,
              payloadHash: input.payloadHash,
            });
            return { kind: 'recorded' as const };
          }),
        },
      });
      const response = await service.create(createVersionedRequest(payload));
      return { authorityWrites, body: await response.json(), status: response.status };
    };
    const [legacyWrite, currentWrite] = await Promise.all([
      runAuthorityWrite({ legacyValue: 'same' }),
      runAuthorityWrite({ value: 'same', optionalExpandedField: 'ignored-by-v1' }),
    ]);
    expect(legacyWrite).toEqual(currentWrite);
    expect(currentWrite).toEqual({
      authorityWrites: [{
        actorKey: 'user:42',
        code: 'ARENA_VERSION_COMPATIBILITY_REJECTED',
        payloadHash: 'hash:{"value":"same"}',
      }],
      body: {
        error: 'version-compatible-rejection',
        generationId: 'generation-1',
      },
      status: 400,
    });
  });

  test('durably records an auditable preflight rejection before exposing its stable identity', async () => {
    const store = new MemoryReplayStore();
    const reserve = vi.spyOn(store, 'reserve');
    const execute = vi.fn(async () => ({ status: 'completed' as const }));
    const record = vi.fn(async () => ({ kind: 'recorded' as const }));
    const service = createService(store, {
      materializationVersion: 'test-materialization-v1',
      preflight: vi.fn(async () => ({
        kind: 'auditable-rejection' as const,
        actorKey: 'user:42',
        generationRequestId: 'request-auditable',
        response: Response.json({
          error: '输入内容不合规',
          shouldRedirect: true,
          reason: '使用危险符文',
        }, { status: 400 }),
        code: 'ARENA_CONTENT_POLICY_REJECTED',
        stage: 'safety-policy',
        fingerprintPayload: { mode: 'classic', combatants: ['redacted'] },
        audit: {
          endpoint: 'api/generate-battle-story',
          generationMode: 'non-stream' as const,
          startedAt: '2026-08-25T04:00:00.000Z',
          mode: 'classic',
          pvpContext: { roomId: 'room-1', matchId: 'match-1', roundId: 'round-1' },
        },
      })),
      materialize: vi.fn(),
      execute,
    }, { rejectedTerminalRecorder: { record } });

    const response = await service.create(createRequest('request-auditable'));

    expect(response.status).toBe(400);
    expect(response.headers.get('x-mahoshojo-generation-id')).toBe('generation-1');
    expect(response.headers.get('x-mahoshojo-generation-terminal-status')).toBe('failed');
    expect(response.headers.get('x-mahoshojo-generation-request-id')).toBe('request-auditable');
    await expect(response.json()).resolves.toEqual({
      error: '输入内容不合规',
      shouldRedirect: true,
      reason: '使用危险符文',
      generationId: 'generation-1',
    });
    expect(record).toHaveBeenCalledWith(expect.objectContaining({
      generationId: 'generation-1',
      generationRequestId: 'request-auditable',
      actorKey: 'user:42',
      payloadHash: 'hash:{"mode":"classic","combatants":["redacted"]}',
      code: 'ARENA_CONTENT_POLICY_REJECTED',
      stage: 'safety-policy',
      pvpContext: { roomId: 'room-1', matchId: 'match-1', roundId: 'round-1' },
    }));
    expect(reserve).toHaveBeenCalledTimes(1);
    expect(store.states.get('generation-1')?.terminal).toMatchObject({
      status: 'failed',
      code: 'ARENA_CONTENT_POLICY_REJECTED',
    });
    expect(store.states.get('generation-1')?.snapshot).toMatchObject({
      status: 'failed',
      markdown: '',
      reasoning: '',
      lastEventId: '1-0',
    });
    expect(store.events.get('generation-1')).toEqual([
      expect.objectContaining({
        id: '1-0',
        type: 'error',
        data: expect.objectContaining({
          ok: false,
          status: 'failed',
          code: 'ARENA_CONTENT_POLICY_REJECTED',
        }),
      }),
    ]);
    expect(execute).not.toHaveBeenCalled();
  });

  test('snapshots rejection bytes before committing and preserves non-JSON bodies exactly', async () => {
    const record = vi.fn(async () => ({ kind: 'recorded' as const }));
    const bytes = new Uint8Array([0, 255, 1, 128, 10]);
    const service = createService(new MemoryReplayStore(), {
      materializationVersion: 'test-materialization-v1',
      preflight: vi.fn(async () => ({
        kind: 'auditable-rejection' as const,
        actorKey: 'user:42',
        generationRequestId: 'request-binary-rejection',
        response: new Response(bytes, {
          status: 400,
          headers: { 'Content-Type': 'application/octet-stream' },
        }),
        code: 'ARENA_BINARY_REJECTED',
        stage: 'payload-validation',
        fingerprintPayload: { value: 'same' },
        audit: {
          endpoint: 'api/generate-battle-story',
          generationMode: 'non-stream' as const,
          startedAt: '2026-08-25T04:00:00.000Z',
          mode: 'classic',
          pvpContext: { roomId: 'room-1', matchId: 'match-1', roundId: 'round-1' },
        },
      })),
      materialize: vi.fn(),
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    }, { rejectedTerminalRecorder: { record } });

    const response = await service.create(createRequest('request-binary-rejection'));

    expect(response.headers.get('x-mahoshojo-generation-terminal-status')).toBe('failed');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    expect(record).toHaveBeenCalledTimes(1);
  });

  test('does not commit when an auditable rejection response cannot be snapshotted', async () => {
    const usedResponse = Response.json({ error: 'already read' }, { status: 400 });
    await usedResponse.text();
    const throwingResponse = new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new Error('stream failed'));
      },
    }), { status: 400 });
    const record = vi.fn(async () => ({ kind: 'recorded' as const }));
    const buildService = (response: Response, generationRequestId: string) => createService(
      new MemoryReplayStore(),
      {
        materializationVersion: 'test-materialization-v1',
        preflight: vi.fn(async () => ({
          kind: 'auditable-rejection' as const,
          actorKey: 'user:42',
          generationRequestId,
          response,
          code: 'ARENA_REJECTION_RESPONSE_INVALID',
          stage: 'payload-validation',
          fingerprintPayload: { value: 'same' },
          audit: {
            endpoint: 'api/generate-battle-story',
            generationMode: 'non-stream' as const,
            startedAt: '2026-08-25T04:00:00.000Z',
            mode: 'classic',
            pvpContext: { roomId: 'room-1', matchId: 'match-1', roundId: 'round-1' },
          },
        })),
        materialize: vi.fn(),
        execute: vi.fn(async () => ({ status: 'completed' as const })),
      },
      { rejectedTerminalRecorder: { record } },
    );

    const used = await buildService(usedResponse, 'request-used-response')
      .create(createRequest('request-used-response'));
    const throwing = await buildService(throwingResponse, 'request-throwing-response')
      .create(createRequest('request-throwing-response'));

    expect(used.headers.get('x-mahoshojo-generation-id')).toBeNull();
    expect(throwing.headers.get('x-mahoshojo-generation-id')).toBeNull();
    expect(record).not.toHaveBeenCalled();
  });

  test('keeps the durable identity when Redis terminal projection fails after D1 commit', async () => {
    const store = new MemoryReplayStore();
    vi.spyOn(store, 'markTerminal').mockRejectedValue(new Error('Redis unavailable'));
    const record = vi.fn(async () => ({ kind: 'recorded' as const }));
    const service = createService(store, {
      materializationVersion: 'test-materialization-v1',
      preflight: vi.fn(async () => ({
        kind: 'auditable-rejection' as const,
        actorKey: 'user:42',
        generationRequestId: 'request-d1-durable',
        response: Response.json({ error: 'rejected' }, { status: 400 }),
        code: 'ARENA_CONTENT_POLICY_REJECTED',
        stage: 'safety-policy',
        fingerprintPayload: { value: 'same' },
        audit: {
          endpoint: 'api/generate-battle-story',
          generationMode: 'non-stream' as const,
          startedAt: '2026-08-25T04:00:00.000Z',
          mode: 'classic',
          pvpContext: { roomId: 'room-1', matchId: 'match-1', roundId: 'round-1' },
        },
      })),
      materialize: vi.fn(),
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    }, { rejectedTerminalRecorder: { record } });

    const response = await service.create(createRequest('request-d1-durable'));

    expect(response.headers.get('x-mahoshojo-generation-id')).toBe('generation-1');
    expect(response.headers.get('x-mahoshojo-generation-terminal-status')).toBe('failed');
    expect(record).toHaveBeenCalledTimes(1);
    expect(store.states.has('generation-1')).toBe(true);
  });

  test('fails an auditable rejection soft without returning a dangling generation identity', async () => {
    const store = new MemoryReplayStore();
    const reserve = vi.spyOn(store, 'reserve');
    const service = createService(store, {
      materializationVersion: 'test-materialization-v1',
      preflight: vi.fn(async () => ({
        kind: 'auditable-rejection' as const,
        actorKey: 'user:42',
        generationRequestId: 'request-audit-failed',
        response: Response.json({ error: '业务校验失败' }, { status: 400 }),
        code: 'ARENA_PARTICIPANTS_INVALID',
        stage: 'payload-validation',
        fingerprintPayload: { value: 'same' },
        audit: {
          endpoint: 'api/generate-battle-story',
          generationMode: 'non-stream' as const,
          startedAt: '2026-08-25T04:00:00.000Z',
          mode: 'classic',
          pvpContext: { roomId: 'room-1', matchId: 'match-1', roundId: 'round-1' },
        },
      })),
      materialize: vi.fn(),
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    }, {
      rejectedTerminalRecorder: {
        record: vi.fn(async () => { throw new Error('D1 unavailable'); }),
      },
    });

    const response = await service.create(createRequest('request-audit-failed'));

    expect(response.status).toBe(400);
    expect(response.headers.get('x-mahoshojo-generation-id')).toBeNull();
    await expect(response.json()).resolves.toEqual({ error: '业务校验失败' });
    expect(reserve).toHaveBeenCalledTimes(1);
    expect(store.states.size).toBe(0);
  });

  test('fails a conflicting auditable rejection closed without reusing the durable identity', async () => {
    const store = new MemoryReplayStore();
    const service = createService(store, {
      materializationVersion: 'test-materialization-v1',
      preflight: vi.fn(async () => ({
        kind: 'auditable-rejection' as const,
        actorKey: 'user:42',
        generationRequestId: 'request-audit-conflict',
        response: Response.json({ error: '业务校验失败' }, { status: 400 }),
        code: 'ARENA_PARTICIPANTS_INVALID',
        stage: 'payload-validation',
        fingerprintPayload: { value: 'changed' },
        audit: {
          endpoint: 'api/generate-battle-story',
          generationMode: 'non-stream' as const,
          startedAt: '2026-08-25T04:00:00.000Z',
          mode: 'classic',
          pvpContext: { roomId: 'room-1', matchId: 'match-1', roundId: 'round-1' },
        },
      })),
      materialize: vi.fn(),
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    }, {
      rejectedTerminalRecorder: {
        record: vi.fn(async () => ({ kind: 'conflict' as const })),
      },
    });

    const response = await service.create(createRequest('request-audit-conflict'));

    expect(response.status).toBe(409);
    expect(response.headers.get('x-mahoshojo-generation-id')).toBeNull();
    await expect(response.json()).resolves.toMatchObject({ code: 'GENERATION_REQUEST_CONFLICT' });
    expect(store.states.size).toBe(0);
  });

  test('fences a concurrent valid create while an auditable rejection becomes durable', async () => {
    const store = new MemoryReplayStore();
    let releaseRecord!: () => void;
    let notifyRecordStarted!: () => void;
    const recordGate = new Promise<void>((resolve) => { releaseRecord = resolve; });
    const recordStarted = new Promise<void>((resolve) => { notifyRecordStarted = resolve; });
    const record = vi.fn(async () => {
      notifyRecordStarted();
      await recordGate;
      return { kind: 'recorded' as const };
    });
    const execute = vi.fn(async () => ({ status: 'completed' as const }));
    let preflightCalls = 0;
    const service = createService(store, {
      materializationVersion: 'test-materialization-v1',
      preflight: vi.fn(async ({ actorKey, generationRequestId, payload }) => {
        preflightCalls += 1;
        if (preflightCalls === 1) {
          return {
            kind: 'auditable-rejection' as const,
            actorKey,
            generationRequestId,
            response: Response.json({ error: '业务校验失败' }, { status: 400 }),
            code: 'ARENA_PARTICIPANTS_INVALID',
            stage: 'payload-validation',
            fingerprintPayload: { value: payload.value },
            audit: {
              endpoint: 'api/generate-battle-story',
              generationMode: 'non-stream' as const,
              startedAt: '2026-08-25T04:00:00.000Z',
              mode: 'classic',
              pvpContext: { roomId: 'room-1', matchId: 'match-1', roundId: 'round-1' },
            },
          };
        }
        return {
          semanticPayload: { value: payload.value },
          materializationPayload: { value: payload.value },
        };
      }),
      materialize: vi.fn(async ({ payload }) => ({ executionPayload: payload })),
      execute,
    }, { rejectedTerminalRecorder: { record } });

    const rejectionPromise = service.createSubscription(
      createRequest('request-concurrent-audit'),
    );
    await recordStarted;
    const concurrent = await service.createSubscription(
      createRequest('request-concurrent-audit'),
    );

    expect(concurrent).not.toBeInstanceOf(Response);
    expect(execute).not.toHaveBeenCalled();
    releaseRecord();
    const rejection = await rejectionPromise;
    expect(rejection).toBeInstanceOf(Response);
    expect((rejection as Response).headers.get('x-mahoshojo-generation-id'))
      .toBe('generation-1');
    expect(store.states.get('generation-1')?.terminal?.status).toBe('failed');
    expect(execute).not.toHaveBeenCalled();
  });

  test('converts an owned reservation directly into an auditable materialization terminal', async () => {
    const store = new MemoryReplayStore();
    const releaseReservation = vi.spyOn(store, 'releaseReservation');
    const record = vi.fn(async () => ({ kind: 'recorded' as const }));
    const execute = vi.fn(async () => ({ status: 'completed' as const }));
    const service = createService(store, {
      materializationVersion: 'test-materialization-v1',
      preflight: vi.fn(async ({ payload }) => ({
        semanticPayload: payload,
        materializationPayload: payload,
      })),
      materialize: vi.fn(async () => ({
        kind: 'auditable-rejection' as const,
        actorKey: 'user:42',
        generationRequestId: 'request-materialization-audit',
        response: Response.json({ error: '生成准备失败' }, { status: 422 }),
        code: 'ARENA_MATERIALIZATION_REJECTED',
        stage: 'materialization',
        fingerprintPayload: { value: 'same' },
        audit: {
          endpoint: 'api/generate-battle-story',
          generationMode: 'non-stream' as const,
          startedAt: '2026-08-25T04:00:00.000Z',
          mode: 'classic',
          pvpContext: { roomId: 'room-1', matchId: 'match-1', roundId: 'round-1' },
        },
      })),
      execute,
    }, { rejectedTerminalRecorder: { record } });

    const response = await service.create(createRequest('request-materialization-audit'));

    expect(response.status).toBe(422);
    expect(response.headers.get('x-mahoshojo-generation-id')).toBe('generation-1');
    expect(releaseReservation).not.toHaveBeenCalled();
    expect(store.requests.size).toBe(1);
    expect(store.states.get('generation-1')?.terminal?.status).toBe('failed');
    expect(execute).not.toHaveBeenCalled();
  });

  test('keeps materialization rejection ownership fenced while D1 becomes durable', async () => {
    const store = new MemoryReplayStore();
    let releaseRecord!: () => void;
    let notifyRecordStarted!: () => void;
    const recordGate = new Promise<void>((resolve) => { releaseRecord = resolve; });
    const recordStarted = new Promise<void>((resolve) => { notifyRecordStarted = resolve; });
    const record = vi.fn(async () => {
      notifyRecordStarted();
      await recordGate;
      return { kind: 'recorded' as const };
    });
    const execute = vi.fn(async () => ({ status: 'completed' as const }));
    let materializeCalls = 0;
    const service = createService(store, {
      materializationVersion: 'test-materialization-v1',
      preflight: vi.fn(async ({ payload }) => ({
        semanticPayload: payload,
        materializationPayload: payload,
      })),
      materialize: vi.fn(async ({ actorKey, generationRequestId, payload }) => {
        materializeCalls += 1;
        if (materializeCalls === 1) {
          return {
            kind: 'auditable-rejection' as const,
            actorKey,
            generationRequestId,
            response: Response.json({ error: '生成准备失败' }, { status: 422 }),
            code: 'ARENA_MATERIALIZATION_REJECTED',
            stage: 'materialization',
            fingerprintPayload: payload,
            audit: {
              endpoint: 'api/generate-battle-story',
              generationMode: 'non-stream' as const,
              startedAt: '2026-08-25T04:00:00.000Z',
              mode: 'classic',
              pvpContext: { roomId: 'room-1', matchId: 'match-1', roundId: 'round-1' },
            },
          };
        }
        return { executionPayload: payload };
      }),
      execute,
    }, { rejectedTerminalRecorder: { record } });

    const rejected = service.createSubscription(createRequest('request-materialization-race'));
    await recordStarted;
    const concurrent = await service.createSubscription(createRequest('request-materialization-race'));

    expect(concurrent).not.toBeInstanceOf(Response);
    expect(execute).not.toHaveBeenCalled();
    releaseRecord();
    const response = await rejected;
    expect(response).toBeInstanceOf(Response);
    expect((response as Response).headers.get('x-mahoshojo-generation-id'))
      .toBe('generation-1');
    expect(store.states.get('generation-1')?.terminal?.status).toBe('failed');
    expect(execute).not.toHaveBeenCalled();
  });

  test('does not expose identity when materialization recorder and fence release both fail', async () => {
    const store = new MemoryReplayStore();
    vi.spyOn(store, 'releaseReservation').mockRejectedValue(new Error('Redis unavailable'));
    const record = vi.fn(async () => { throw new Error('D1 unavailable'); });
    const service = createService(store, {
      materializationVersion: 'test-materialization-v1',
      preflight: vi.fn(async ({ payload }) => ({
        semanticPayload: payload,
        materializationPayload: payload,
      })),
      materialize: vi.fn(async () => ({
        kind: 'auditable-rejection' as const,
        actorKey: 'user:42',
        generationRequestId: 'request-materialization-release-failed',
        response: Response.json({ error: '生成准备失败' }, { status: 422 }),
        code: 'ARENA_MATERIALIZATION_REJECTED',
        stage: 'materialization',
        fingerprintPayload: { value: 'same' },
        audit: {
          endpoint: 'api/generate-battle-story',
          generationMode: 'non-stream' as const,
          startedAt: '2026-08-25T04:00:00.000Z',
          mode: 'classic',
          pvpContext: { roomId: 'room-1', matchId: 'match-1', roundId: 'round-1' },
        },
      })),
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    }, { rejectedTerminalRecorder: { record } });

    const response = await service.create(
      createRequest('request-materialization-release-failed'),
    );

    expect(response.status).toBe(422);
    expect(response.headers.get('x-mahoshojo-generation-id')).toBeNull();
    await expect(response.json()).resolves.toEqual({ error: '生成准备失败' });
    expect(record).toHaveBeenCalledTimes(1);
  });

  test('does not audit a typed rejection whose identity does not match the request', async () => {
    const store = new MemoryReplayStore();
    const record = vi.fn(async () => ({ kind: 'recorded' as const }));
    const service = createService(store, {
      materializationVersion: 'test-materialization-v1',
      preflight: vi.fn(async () => ({
        kind: 'auditable-rejection' as const,
        actorKey: 'user:42',
        generationRequestId: 'different-request-id',
        response: Response.json({ error: '业务校验失败' }, { status: 400 }),
        code: 'ARENA_PARTICIPANTS_INVALID',
        stage: 'payload-validation',
        fingerprintPayload: { value: 'same' },
        audit: {
          endpoint: 'api/generate-battle-story',
          generationMode: 'non-stream' as const,
          startedAt: '2026-08-25T04:00:00.000Z',
          mode: 'classic',
          pvpContext: { roomId: 'room-1', matchId: 'match-1', roundId: 'round-1' },
        },
      })),
      materialize: vi.fn(),
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    }, { rejectedTerminalRecorder: { record } });

    const response = await service.create(createRequest('request-identity-mismatch'));

    expect(response.status).toBe(400);
    expect(response.headers.get('x-mahoshojo-generation-id')).toBeNull();
    expect(record).not.toHaveBeenCalled();
  });

  test('returns newly issued actor credential without treating generation id as credential', async () => {
    const store = new MemoryReplayStore();
    const service = createService(
      store,
      { execute: async () => ({ status: 'completed' }) },
      { actorResponseHeaders: { 'X-Mahoshojo-Generation-Actor-Token': 'signed-token' } },
    );

    const response = await service.create(createRequest('request-1'));
    expect(response.headers.get('x-mahoshojo-generation-actor-token')).toBe('signed-token');
    await response.text();
  });

  test('same actor/request/payload reuses one generation and starts only one producer', async () => {
    const store = new MemoryReplayStore();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const execute = vi.fn(async ({ emit }) => {
      await emit({ type: 'markdown', data: { chunk: 'A' } });
      await gate;
      return { status: 'completed' as const };
    });
    const service = createService(store, { execute });

    const first = await service.create(createRequest('request-1'));
    const second = await service.create(createRequest('request-1'));

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(first.headers.get('x-mahoshojo-generation-id')).toBe('generation-1');
    expect(second.headers.get('x-mahoshojo-generation-id')).toBe('generation-1');
    expect(execute).toHaveBeenCalledTimes(1);
    release();
    await readResponseText(first);
    await readResponseText(second);
  });

  test('exposes the replay lifecycle as typed subscriptions without starting a second producer', async () => {
    const store = new MemoryReplayStore();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const execute = vi.fn(async ({ emit }) => {
      await emit({ type: 'markdown', data: { chunk: 'typed' } });
      await gate;
      return { status: 'completed' as const, resultRef: 'arena/generation-1.md' };
    });
    const service = createService(store, { execute }, {
      actorResponseHeaders: { 'X-Mahoshojo-Generation-Actor-Token': 'signed-token' },
    });

    const first = await (service as any).createSubscription(createRequest('request-typed'));
    const second = await (service as any).createSubscription(createRequest('request-typed'));

    expect(first).not.toBeInstanceOf(Response);
    expect(second).not.toBeInstanceOf(Response);
    expect(first).toMatchObject({
      generationId: 'generation-1',
      generationRequestId: 'request-typed',
      headers: {
        'X-Mahoshojo-Generation-Actor-Token': 'signed-token',
      },
    });
    expect(execute).toHaveBeenCalledTimes(1);

    release();
    const readEvents = async (stream: ReadableStream<GenerationStreamEvent>) => {
      const reader = stream.getReader();
      const events: GenerationStreamEvent[] = [];
      while (true) {
        const next = await reader.read();
        if (next.done) return events;
        events.push(next.value);
      }
    };
    const [firstEvents, secondEvents] = await Promise.all([
      readEvents(first.events),
      readEvents(second.events),
    ]);

    for (const events of [firstEvents, secondEvents]) {
      expect(events).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: '1-0', type: 'markdown', data: { chunk: 'typed' } }),
        expect.objectContaining({ type: 'done', data: expect.objectContaining({
          ok: true,
          status: 'completed',
        }) }),
      ]));
    }
  });

  test('projects actor-owned running state without reasoning, telemetry, or raw result refs', async () => {
    const store = new MemoryReplayStore();
    await store.reserve({
      actorKey: 'pvp-room:room-1',
      generationRequestId: 'request-owned-running',
      generationId: 'generation-1',
      payloadHash: 'payload-hash',
      producerToken: 'producer-1',
      now: '2026-08-25T04:00:00.000Z',
      leaseExpiresAt: '2026-08-25T04:02:00.000Z',
    });
    await store.markRunning({
      generationId: 'generation-1',
      producerToken: 'producer-1',
      now: '2026-08-25T04:00:00.000Z',
      leaseExpiresAt: '2026-08-25T04:02:00.000Z',
    });
    await store.writeSnapshot({
      generationId: 'generation-1',
      producerToken: 'producer-1',
      now: '2026-08-25T04:00:01.000Z',
      snapshot: {
        status: 'running',
        markdown: 'authoritative markdown',
        reasoning: 'private chain of thought',
        telemetry: { providerRequestId: 'provider-secret-diagnostic' },
        lastEventId: '7-0',
        updatedAt: '2026-08-25T04:00:01.000Z',
        terminalResultRef: 'r2:must-not-leak',
      },
    });
    const service = createService(store, {
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    });

    const result = await service.readOwnedProjection({
      actorKey: 'pvp-room:room-1',
      generationId: 'generation-1',
    });

    expect(result).toEqual({
      kind: 'found',
      projection: {
        generationId: 'generation-1',
        generationRequestId: 'request-owned-running',
        status: 'running',
        markdown: 'authoritative markdown',
        resumeCursor: '7-0',
        updatedAt: '2026-08-25T04:00:01.000Z',
        finalAuthoritative: false,
        resultAvailable: false,
        generationRecordId: null,
        errorCode: null,
      },
    });
    expect(JSON.stringify(result)).not.toMatch(/reasoning|telemetry|provider|r2:/u);
  });

  test('reads an actor-owned D1/R2 terminal as a safe authoritative projection', async () => {
    const store = new MemoryReplayStore();
    const terminalStore: ArenaGenerationTerminalStore = {
      readOwnedTerminal: vi.fn(async ({ actorKey }) => actorKey === 'pvp-room:room-1'
        ? {
          generationId: 'generation-1',
          generationRequestId: 'request-owned-terminal',
          status: 'failed' as const,
          updatedAt: '2026-08-25T04:05:00.000Z',
          resultRef: 'r2:v1/private/output.md',
          markdown: 'full authoritative markdown',
          reasoning: 'must not leak',
          errorCode: 'AI_UPSTREAM_REQUEST_FAILED',
          payloadHash: 'payload-hash',
          contentAvailable: true,
        }
        : null),
    };
    const service = createService(store, {
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    }, { terminalStore });

    const owned = await service.readOwnedProjection({
      actorKey: 'pvp-room:room-1',
      generationId: 'generation-1',
    });
    const hidden = await service.readOwnedProjection({
      actorKey: 'pvp-room:room-other',
      generationId: 'generation-1',
    });

    expect(owned).toEqual({
      kind: 'found',
      projection: {
        generationId: 'generation-1',
        generationRequestId: 'request-owned-terminal',
        status: 'failed',
        markdown: '',
        resumeCursor: null,
        updatedAt: '2026-08-25T04:05:00.000Z',
        finalAuthoritative: true,
        resultAvailable: false,
        generationRecordId: null,
        errorCode: 'AI_UPSTREAM_REQUEST_FAILED',
      },
    });
    expect(hidden).toEqual({ kind: 'not-found' });
    expect(JSON.stringify(owned)).not.toMatch(/reasoning|r2:/u);
  });

  test('rejects a durable terminal whose generation identity differs from the requested resource', async () => {
    const store = new MemoryReplayStore();
    const service = createService(store, {
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    }, {
      terminalStore: {
        readOwnedTerminal: vi.fn(async () => ({
          generationId: 'generation-other',
          generationRequestId: 'request-owned-terminal',
          status: 'failed' as const,
          updatedAt: '2026-08-25T04:05:00.000Z',
          resultRef: null,
          markdown: '',
          reasoning: '',
          payloadHash: 'payload-hash',
        })),
      },
    });

    await expect(service.readOwnedProjection({
      actorKey: 'user:42',
      generationId: 'generation-1',
    })).resolves.toEqual({ kind: 'not-found' });
  });

  test('resumes an actor-owned generation as a typed subscription without a public Request', async () => {
    const store = new MemoryReplayStore();
    await store.reserve({
      actorKey: 'pvp-room:room-1',
      generationRequestId: 'request-owned-resume',
      generationId: 'generation-1',
      payloadHash: 'payload-hash',
      producerToken: 'producer-1',
      now: '2026-08-25T04:00:00.000Z',
      leaseExpiresAt: '2026-08-25T04:02:00.000Z',
    });
    await store.markRunning({
      generationId: 'generation-1',
      producerToken: 'producer-1',
      now: '2026-08-25T04:00:00.000Z',
      leaseExpiresAt: '2026-08-25T04:02:00.000Z',
    });
    await store.appendEvents({
      generationId: 'generation-1',
      producerToken: 'producer-1',
      now: '2026-08-25T04:00:01.000Z',
      events: [{ type: 'markdown', data: { chunk: 'owned replay' } }],
    });
    const service = createService(store, {
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    });

    const result = await service.resumeOwnedSubscription({
      actorKey: 'pvp-room:room-1',
      generationId: 'generation-1',
      after: null,
    });

    expect(result.kind).toBe('subscribed');
    if (result.kind !== 'subscribed') throw new Error('expected owned subscription');
    const reader = result.subscription.events.getReader();
    await expect(reader.read()).resolves.toMatchObject({
      done: false,
      value: { id: '1-0', type: 'markdown', data: { chunk: 'owned replay' } },
    });
    await reader.cancel('test complete');
  });

  test('looks up an actor-owned generation by stable request id', async () => {
    const store = new MemoryReplayStore();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const service = createService(store, {
      execute: vi.fn(async () => {
        await gate;
        return { status: 'completed' as const };
      }),
    }, {
      actorResponseHeaders: { 'X-Mahoshojo-Generation-Actor-Token': 'signed-token' },
    });
    const created = await service.create(createRequest('request-lookup'));

    const lookedUp = await service.lookup(new Request(
      'https://example.test/api/arena/generation-requests/request-lookup',
    ), { generationRequestId: 'request-lookup' });

    expect(lookedUp.status).toBe(200);
    expect(lookedUp.headers.get('x-mahoshojo-generation-actor-token')).toBe('signed-token');
    expect(await lookedUp.json()).toMatchObject({
      generationId: 'generation-1',
      generationRequestId: 'request-lookup',
      status: expect.stringMatching(/^(reserved|running)$/u),
      resumable: true,
    });
    release();
    await created.text();
  });

  test('validates and actor-scopes request-id lookup', async () => {
    const store = new MemoryReplayStore();
    const ownerService = createService(store, {
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    });
    const created = await ownerService.create(createRequest('request-lookup'));
    await created.text();

    const invalid = await ownerService.lookup(new Request(
      'https://example.test/api/arena/generation-requests/short',
    ), { generationRequestId: 'short' });
    const otherActorService = createService(store, {
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    }, { actorKey: 'user:other' });
    const hidden = await otherActorService.lookup(new Request(
      'https://example.test/api/arena/generation-requests/request-lookup',
    ), { generationRequestId: 'request-lookup' });

    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ code: 'GENERATION_REQUEST_ID_INVALID' });
    expect(hidden.status).toBe(404);
    expect(await hidden.json()).toMatchObject({ code: 'GENERATION_REQUEST_NOT_FOUND' });
  });

  test('reports bounded resume lifecycle telemetry without actor or payload data', async () => {
    const store = new MemoryReplayStore();
    const observeArenaGeneration = vi.fn();
    const service = createService(store, {
      execute: vi.fn(async ({ emit }) => {
        await emit({ type: 'markdown', data: { chunk: '正文' } });
        return { status: 'completed' as const };
      }),
    }, { observer: { observeArenaGeneration } });

    const initial = await service.create(createRequest('request-1'));
    await initial.text();
    const reused = await service.create(createRequest('request-1'));
    await reused.body?.cancel('subscriber closed');
    const resumed = await service.resume(new Request(
      'https://example.test/api/arena/generations/generation-1/stream?after=999-0',
    ), { generationId: 'generation-1' });
    await resumed.text();

    expect(observeArenaGeneration).toHaveBeenCalledWith(expect.objectContaining({
      event: 'request',
      outcome: 'created',
      generationId: 'generation-1',
      inputBytes: expect.any(Number),
    }));
    expect(observeArenaGeneration).toHaveBeenCalledWith(expect.objectContaining({
      event: 'request',
      outcome: 'reused',
    }));
    expect(observeArenaGeneration).toHaveBeenCalledWith(expect.objectContaining({
      event: 'client_disconnect',
    }));
    expect(observeArenaGeneration).toHaveBeenCalledWith(expect.objectContaining({
      event: 'resume',
      outcome: 'success',
      latencyMs: expect.any(Number),
    }));
    expect(observeArenaGeneration).toHaveBeenCalledWith(expect.objectContaining({
      event: 'replay',
      snapshotBootstrap: true,
    }));
    expect(JSON.stringify(observeArenaGeneration.mock.calls)).not.toMatch(/user:42|正文/u);
  });

  test('prepares validation and semantic hash before reservation without dropping execution secrets', async () => {
    const store = new MemoryReplayStore();
    const prepare = vi.fn(async ({ payload }) => ({
      executionPayload: payload,
      semanticPayload: { value: payload.value },
    }));
    const execute = vi.fn(async ({ payload }) => {
      expect(payload.providerSecret).toBe('server-use-only');
      return { status: 'completed' as const };
    });
    const service = createService(store, { prepare, execute });
    const request = new Request('https://example.test/api/arena/generate-stream?format=sse', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        generationRequestId: 'request-1',
        value: 'same',
        providerSecret: 'server-use-only',
      }),
    });

    const response = await service.create(request);
    await readResponseText(response);

    expect(prepare).toHaveBeenCalledTimes(1);
    expect(store.states.get('generation-1')?.payloadHash).toBe(
      'hash:{"value":"same"}',
    );
    expect(execute).toHaveBeenCalledTimes(1);
  });

  test('freezes one reservation seed for reused materialization and Provider execution', async () => {
    const store = new MemoryReplayStore();
    const materializedSeeds: string[] = [];
    const materializedRolls: number[] = [];
    let releaseMaterialization!: () => void;
    const materializationGate = new Promise<void>((resolve) => {
      releaseMaterialization = resolve;
    });
    const execute = vi.fn(async ({ payload: input }) => {
      expect(input.adjudicationRoll).toBe(materializedRolls[0]);
      return { status: 'completed' as const };
    });
    const executor = {
      materializationVersion: 'test-materialization-v1',
      preflight: vi.fn(async ({ payload: input }) => ({
        materializationPayload: { ...input, apiKey: 'provider-secret' },
        semanticPayload: { value: input.value },
      })),
      materialize: vi.fn(async ({ payload: input, preparationSeed }) => {
        const adjudicationRoll = Number.parseInt(preparationSeed.slice(0, 2), 16) % 100;
        materializedSeeds.push(preparationSeed);
        materializedRolls.push(adjudicationRoll);
        if (materializedSeeds.length === 2) releaseMaterialization();
        await materializationGate;
        return {
          executionPayload: { ...input, adjudicationRoll },
          responseHeaders: { 'X-Test-Meta': String(adjudicationRoll) },
        };
      }),
      execute,
    } as unknown as ArenaGenerationExecutor;
    const service = createService(store, executor);

    const [first, second] = await Promise.all([
      service.create(createRequest('request-seeded')),
      service.create(createRequest('request-seeded')),
    ]);

    expect(materializedSeeds).toHaveLength(2);
    expect(new Set(materializedSeeds).size).toBe(1);
    expect(first.headers.get('x-test-meta')).toBe(String(materializedRolls[0]));
    expect(second.headers.get('x-test-meta')).toBe(String(materializedRolls[0]));
    expect(execute).toHaveBeenCalledOnce();
    expect(JSON.stringify(store.states.get('generation-1'))).not.toContain('provider-secret');
    expect(JSON.stringify(store.requests)).not.toContain('provider-secret');
    await first.text();
    await second.text();
  });

  test('replays a legacy seedless reservation without rerolling metadata or restarting Provider', async () => {
    const store = new MemoryReplayStore();
    await store.reserve({
      actorKey: 'user:42',
      generationRequestId: 'request-legacy',
      generationId: 'generation-1',
      payloadHash: 'hash:{"value":"same"}',
      producerToken: 'legacy-producer',
      now: '2026-08-25T04:00:00.000Z',
      leaseExpiresAt: '2026-08-25T04:02:00.000Z',
    });
    const materialize = vi.fn(async () => ({
      executionPayload: { shouldNotRun: true },
      responseHeaders: { 'X-Test-Seed': 'rerolled' },
    }));
    const execute = vi.fn(async () => ({ status: 'completed' as const }));
    const service = createService(store, {
      materializationVersion: 'test-materialization-v1',
      preflight: async ({ payload: input }) => ({
        materializationPayload: input,
        semanticPayload: { value: input.value },
      }),
      materialize,
      execute,
    });

    const response = await service.create(createRequest('request-legacy'));

    expect(response.status).toBe(200);
    expect(response.headers.get('x-test-seed')).toBeNull();
    expect(materialize).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    await response.body?.cancel();
  });

  test('fails an old materialization path closed against a new seeded reservation', async () => {
    const store = new MemoryReplayStore();
    const seededExecute = vi.fn(async () => ({ status: 'completed' as const }));
    const seededService = createService(store, {
      materializationVersion: 'test-materialization-v1',
      preflight: async ({ payload: input }) => ({
        materializationPayload: input,
        semanticPayload: { value: input.value },
      }),
      materialize: async ({ payload: input }) => ({
        executionPayload: input,
        responseHeaders: { 'X-Test-Meta': 'frozen' },
      }),
      execute: seededExecute,
    });
    const legacyExecute = vi.fn(async () => ({ status: 'completed' as const }));
    const legacyService = createService(store, {
      prepare: async ({ payload: input }) => ({
        executionPayload: input,
        semanticPayload: { value: input.value },
        responseHeaders: { 'X-Test-Meta': 'rerolled-by-old-instance' },
      }),
      execute: legacyExecute,
    });

    const seeded = await seededService.create(createRequest('request-version-skew'));
    const legacyRetry = await legacyService.create(createRequest('request-version-skew'));

    expect(legacyRetry.status).toBe(409);
    expect(legacyRetry.headers.get('x-test-meta')).toBeNull();
    expect(legacyExecute).not.toHaveBeenCalled();
    expect(seededExecute).toHaveBeenCalledOnce();
    await seeded.text();
  });

  test.each([
    ['response', async () => new Response('invalid materialization', { status: 422 }), 422],
    ['exception', async () => { throw new Error('materialization failed'); }, 500],
  ] as const)(
    'releases a new reservation when materialization returns a %s failure',
    async (_kind, materialize, expectedStatus) => {
      const store = new MemoryReplayStore();
      const execute = vi.fn(async () => ({ status: 'completed' as const }));
      const service = createService(store, {
        materializationVersion: 'test-materialization-v1',
        preflight: async ({ payload: input }) => ({
          materializationPayload: input,
          semanticPayload: { value: input.value },
        }),
        materialize,
        execute,
      });

      const response = await service.create(createRequest('request-materialization-failure'));

      expect(response.status).toBe(expectedStatus);
      expect(store.requests.size).toBe(0);
      expect(store.states.size).toBe(0);
      expect(execute).not.toHaveBeenCalled();
    },
  );

  test('same request id with conflicting semantic payload fails closed', async () => {
    const store = new MemoryReplayStore();
    const execute = vi.fn(async () => ({ status: 'completed' as const }));
    const service = createService(store, { execute });

    const first = await service.create(createRequest('request-1', 'first'));
    const conflict = await service.create(createRequest('request-1', 'second'));

    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ code: 'GENERATION_REQUEST_CONFLICT' });
    expect(execute).toHaveBeenCalledTimes(1);
    await readResponseText(first);
  });

  test('reservation unavailable fails before provider starts', async () => {
    const store = new MemoryReplayStore();
    store.reserveUnavailable = true;
    const execute = vi.fn(async () => ({ status: 'completed' as const }));
    const service = createService(store, { execute });

    const response = await service.create(createRequest('request-1'));

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: 'GENERATION_RESERVATION_UNAVAILABLE' });
    expect(execute).not.toHaveBeenCalled();
  });

  test.each([
    { name: 'missing Content-Length', contentLength: undefined },
    { name: 'forged small Content-Length', contentLength: '16' },
  ])('incrementally rejects an oversized create body with $name before preparation, reservation, or Provider', async ({ contentLength }) => {
    const store = new MemoryReplayStore();
    const prepare = vi.fn(async ({ payload }) => ({
      executionPayload: payload,
      semanticPayload: payload,
    }));
    const execute = vi.fn(async () => ({ status: 'completed' as const }));
    const service = createService(store, { prepare, execute });
    const oversizedChunk = new Uint8Array(MAX_ARENA_CREATE_BODY_BYTES + 1);
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(oversizedChunk);
      },
      cancel() {
        cancelled = true;
      },
    });
    const headers = new Headers({ 'Content-Type': 'application/json' });
    if (contentLength) headers.set('Content-Length', contentLength);
    const response = await service.create(new Request(
      'https://example.test/api/arena/generate-stream',
      {
        method: 'POST',
        headers,
        body,
        duplex: 'half',
      } as RequestInit & { duplex: 'half' },
    ));

    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ code: 'ARENA_REQUEST_TOO_LARGE' });
    expect(cancelled).toBe(true);
    expect(prepare).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect(store.states).toHaveLength(0);
  });

  test('rejects a declared oversized body without reading it', async () => {
    const store = new MemoryReplayStore();
    const execute = vi.fn(async () => ({ status: 'completed' as const }));
    const service = createService(store, { execute });
    const pull = vi.fn();
    const response = await service.create(new Request(
      'https://example.test/api/arena/generate-stream',
      {
        method: 'POST',
        headers: {
          'Content-Length': String(MAX_ARENA_CREATE_BODY_BYTES + 1),
          'Content-Type': 'application/json',
        },
        body: new ReadableStream<Uint8Array>({ pull }, { highWaterMark: 0 }),
        duplex: 'half',
      } as RequestInit & { duplex: 'half' },
    ));

    expect(response.status).toBe(413);
    expect(pull).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });

  test('accepts a valid create body exactly at the byte boundary', async () => {
    const store = new MemoryReplayStore();
    const execute = vi.fn(async () => ({ status: 'completed' as const }));
    const service = createService(store, { execute });
    const prefix = '{"generationRequestId":"request-boundary","value":"';
    const suffix = '"}';
    const exactBody = `${prefix}${'x'.repeat(MAX_ARENA_CREATE_BODY_BYTES - prefix.length - suffix.length)}${suffix}`;

    const response = await service.create(new Request(
      'https://example.test/api/arena/generate-stream',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: exactBody,
      },
    ));

    expect(response.status).toBe(200);
    await response.text();
    expect(execute).toHaveBeenCalledOnce();
  });

  test('does not read an unauthenticated create body', async () => {
    const store = new MemoryReplayStore();
    const execute = vi.fn(async () => ({ status: 'completed' as const }));
    const service = createService(store, { execute }, { authenticated: false });
    const pull = vi.fn();
    const response = await service.create(new Request(
      'https://example.test/api/arena/generate-stream',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: new ReadableStream<Uint8Array>({ pull }, { highWaterMark: 0 }),
        duplex: 'half',
      } as RequestInit & { duplex: 'half' },
    ));

    expect(response.status).toBe(401);
    expect(pull).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });

  test('reservation unavailable reuses an actor-owned durable terminal without starting provider', async () => {
    const store = new MemoryReplayStore();
    store.reserveUnavailable = true;
    const execute = vi.fn(async () => ({ status: 'completed' as const }));
    const service = createService(store, { execute }, {
      terminalStore: {
        readOwnedTerminal: vi.fn(async () => ({
          generationId: 'generation-1',
          generationRequestId: 'request-1',
          status: 'completed' as const,
          updatedAt: '2026-08-25T03:59:00.000Z',
          resultRef: 'arena-reports/generation-1.json',
          markdown: 'durable terminal',
          reasoning: '',
          payloadHash: 'hash:{"value":"same"}',
          contentAvailable: true,
        })),
      },
    });

    const response = await service.create(createRequest('request-1'));

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(await response.text()).toContain('durable terminal');
    expect(execute).not.toHaveBeenCalled();
  });

  test('marks failed durable terminal fallback identities explicitly', async () => {
    const store = new MemoryReplayStore();
    store.reserveUnavailable = true;
    const service = createService(store, {
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    }, {
      terminalStore: {
        readOwnedTerminal: vi.fn(async () => ({
          generationId: 'generation-1',
          generationRequestId: 'request-1',
          status: 'failed' as const,
          updatedAt: '2026-08-25T03:59:00.000Z',
          resultRef: null,
          markdown: '',
          reasoning: '',
          payloadHash: 'hash:{"value":"same"}',
          contentAvailable: true,
        })),
      },
    });

    const response = await service.create(createRequest('request-1'));

    expect(response.status).toBe(200);
    expect(response.headers.get('x-mahoshojo-generation-fallback')).toBe('terminal');
    expect(response.headers.get('x-mahoshojo-generation-terminal-status')).toBe('failed');
    expect(await response.text()).toContain('event: error');
  });

  test('seeded runtime accepts a matching legacy durable hash without rematerializing metadata', async () => {
    const store = new MemoryReplayStore();
    store.reserveUnavailable = true;
    const materialize = vi.fn(async () => ({ executionPayload: {} }));
    const execute = vi.fn(async () => ({ status: 'completed' as const }));
    const service = createService(store, {
      materializationVersion: 'test-materialization-v1',
      preflight: async ({ payload: input }) => ({
        materializationPayload: input,
        semanticPayload: { value: input.value },
      }),
      materialize,
      execute,
    }, {
      terminalStore: {
        readOwnedTerminal: vi.fn(async () => ({
          generationId: 'generation-1',
          generationRequestId: 'request-legacy-durable',
          status: 'completed' as const,
          updatedAt: '2026-08-25T03:59:00.000Z',
          resultRef: 'arena-reports/generation-1.json',
          markdown: 'legacy durable terminal',
          reasoning: '',
          payloadHash: 'hash:{"value":"same"}',
          contentAvailable: true,
        })),
      },
    });

    const response = await service.create(createRequest('request-legacy-durable'));

    expect(response.status).toBe(200);
    expect(await response.text()).toContain('legacy durable terminal');
    expect(materialize).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });

  test('an incomplete durable finalization blocks provider restart after Redis state loss', async () => {
    const store = new MemoryReplayStore();
    const execute = vi.fn(async () => ({ status: 'completed' as const }));
    const service = createService(store, { execute }, {
      terminalStore: {
        readOwnedTerminal: vi.fn(async () => null),
        inspectOwnedFinalization: vi.fn(async () => ({
          kind: 'pending' as const,
          payloadHash: 'hash:{"value":"same"}',
        })),
      },
    });

    const response = await service.create(createRequest('request-1'));

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: 'GENERATION_FINALIZATION_PENDING' });
    expect(execute).not.toHaveBeenCalled();
    expect(store.states.has('generation-1')).toBe(false);
  });

  test('owned pending durable finalization is 503 rather than 404 after Redis expiry', async () => {
    const store = new MemoryReplayStore();
    const service = createService(store, {
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    }, {
      terminalStore: {
        readOwnedTerminal: vi.fn(async () => null),
        inspectOwnedFinalization: vi.fn(async () => ({
          kind: 'pending' as const,
          payloadHash: 'payload-hash',
        })),
      },
    });

    const response = await service.status(new Request(
      'https://example.test/api/arena/generations/generation-1',
    ), { generationId: 'generation-1' });

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: 'GENERATION_FINALIZATION_PENDING' });
  });

  test('keeps Redis finalizing for lease reaping when durable finalization fails', async () => {
    const store = new MemoryReplayStore();
    const execute = vi.fn(async (input: Parameters<ArenaGenerationExecutor['execute']>[0]) => {
      await input.claimFinalization({ status: 'completed' });
      throw new ArenaGenerationFinalizationPendingError();
    });
    const service = createService(store, { execute });

    const response = await service.create(createRequest('request-1'));
    await vi.waitFor(() => {
      expect(store.states.get('generation-1')).toMatchObject({
        status: 'finalizing',
        terminal: null,
      });
    });
    await response.body?.cancel();

    expect(execute).toHaveBeenCalledOnce();
  });

  test('does not rewrite a completed executor result as failed when Redis terminal projection fails', async () => {
    const store = new MemoryReplayStore();
    const markTerminal = vi.spyOn(store, 'markTerminal')
      .mockRejectedValueOnce(new Error('Redis terminal write unavailable'));
    const execute = vi.fn(async (input: Parameters<ArenaGenerationExecutor['execute']>[0]) => {
      await input.emit({ type: 'markdown', data: { chunk: '完整战报正文' } });
      await input.claimFinalization({ status: 'completed' });
      return { status: 'completed' as const };
    });
    const service = createService(store, { execute });

    const response = await service.create(createRequest('request-1'));
    await vi.waitFor(() => {
      expect(markTerminal).toHaveBeenCalledTimes(1);
    });
    await response.body?.cancel();

    expect(markTerminal).toHaveBeenCalledWith(expect.objectContaining({
      terminal: expect.objectContaining({ status: 'completed' }),
    }));
    expect(store.events.get('generation-1') ?? []).not.toContainEqual(
      expect.objectContaining({ type: 'error' }),
    );
    expect(store.states.get('generation-1')).toMatchObject({
      status: 'finalizing',
      terminal: null,
      snapshot: expect.objectContaining({ markdown: '完整战报正文' }),
    });
    expect(execute).toHaveBeenCalledOnce();
  });

  test('an indeterminate finalization claim cannot be converted into a Redis-only terminal', async () => {
    const store = new MemoryReplayStore();
    const execute = vi.fn(async (input: Parameters<ArenaGenerationExecutor['execute']>[0]) => {
      try {
        await input.claimFinalization({ status: 'completed' });
      } catch (error) {
        throw new ArenaGenerationFinalizationPendingError(error);
      }
      throw new Error('unexpected claim success');
    });
    store.claimFinalization = vi.fn(async () => { throw new Error('Redis timeout'); });
    const service = createService(store, { execute });

    const response = await service.create(createRequest('request-1'));
    await vi.waitFor(() => {
      expect(store.states.get('generation-1')).toMatchObject({
        status: 'running',
        terminal: null,
      });
    });
    await response.body?.cancel();

    expect(store.markTerminalCalls).toBe(0);
    expect(execute).toHaveBeenCalledOnce();
  });

  test('an expired completed intent stays pending instead of becoming producer_lost', async () => {
    const store = new MemoryReplayStore();
    let currentTime = new Date('2026-08-25T04:00:00.000Z');
    const execute = vi.fn(async (input: Parameters<ArenaGenerationExecutor['execute']>[0]) => {
      await input.claimFinalization({ status: 'completed' });
      throw new ArenaGenerationFinalizationPendingError(new Error('D1 unavailable'));
    });
    const terminalStore: ArenaGenerationTerminalStore = {
      readOwnedTerminal: vi.fn(async () => null),
      inspectOwnedFinalization: vi.fn()
        .mockResolvedValueOnce({ kind: 'not-found' as const })
        .mockResolvedValue({
          kind: 'pending' as const,
          payloadHash: 'hash:{"value":"same"}',
        }),
      reconcileExpiredLease: vi.fn(async () => { throw new Error('must not reap intent'); }),
    };
    const service = createService(store, { execute }, {
      terminalStore,
      leaseDurationMs: 10,
      now: () => currentTime,
    });

    const response = await service.create(createRequest('request-1'));
    await vi.waitFor(() => {
      expect(store.states.get('generation-1')?.status).toBe('finalizing');
    });
    currentTime = new Date('2026-08-25T04:01:00.000Z');
    const status = await service.status(new Request(
      'https://example.test/api/arena/generations/generation-1',
    ), { generationId: 'generation-1' });
    await response.body?.cancel();

    expect(status.status).toBe(503);
    await expect(status.json()).resolves.toMatchObject({
      code: 'GENERATION_FINALIZATION_PENDING',
    });
    expect(terminalStore.reconcileExpiredLease).not.toHaveBeenCalled();
    expect(store.events.get('generation-1') ?? []).not.toContainEqual(
      expect.objectContaining({ type: 'error' }),
    );
    expect(execute).toHaveBeenCalledOnce();
  });

  test.each([
    ['request identity', { generationRequestId: 'request-other', payloadHash: 'payload-hash' }],
    ['payload identity', { generationRequestId: 'request-1', payloadHash: 'payload-other' }],
  ])('an already-open replay stream rejects a late durable terminal with mismatched %s', async (
    _label,
    terminalIdentity,
  ) => {
    const store = new MemoryReplayStore();
    await store.reserve({
      actorKey: 'user:42',
      generationRequestId: 'request-1',
      generationId: 'generation-1',
      payloadHash: 'payload-hash',
      producerToken: 'producer-token-1',
      now: '2026-08-25T04:00:00.000Z',
      leaseExpiresAt: '2026-08-25T04:10:00.000Z',
    });
    await store.markRunning({
      generationId: 'generation-1',
      producerToken: 'producer-token-1',
      now: '2026-08-25T04:00:00.000Z',
      leaseExpiresAt: '2026-08-25T04:10:00.000Z',
    });
    const runningState = structuredClone(store.states.get('generation-1')!);
    const terminalState = {
      ...structuredClone(runningState),
      status: 'completed' as const,
      leaseExpiresAt: null,
      snapshot: null,
      terminal: { status: 'completed' as const, resultRef: 'r2:must-not-project' },
    };
    const readState = vi.spyOn(store, 'readState');
    readState
      .mockResolvedValueOnce(runningState)
      .mockResolvedValue(terminalState);
    vi.spyOn(store as GenerationReplayStore, 'readAfter').mockResolvedValue({
      kind: 'stream-missing',
      events: [],
    });
    const service = createService(store, {
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    }, {
      terminalStore: {
        readOwnedTerminal: vi.fn(async () => ({
          generationId: 'generation-1',
          ...terminalIdentity,
          status: 'completed' as const,
          updatedAt: '2026-08-25T04:01:00.000Z',
          resultRef: 'r2:must-not-project',
          markdown: 'must not be projected',
          reasoning: '',
          contentAvailable: true,
        })),
      },
    });

    const response = await service.resume(new Request(
      'https://example.test/api/arena/generations/generation-1/stream',
    ), { generationId: 'generation-1' });
    const replay = await response.text();

    expect(replay).toContain('GENERATION_TERMINAL_RECONCILIATION_PENDING');
    expect(replay).not.toContain('must not be projected');
  });

  test('cancel-by-request fails closed to durable terminal state when Redis is unavailable', async () => {
    const store = new MemoryReplayStore();
    store.cancelUnavailable = true;
    const service = createService(store, {
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    }, {
      terminalStore: {
        readOwnedTerminal: vi.fn(async () => null),
        inspectOwnedFinalization: vi.fn(async () => ({
          kind: 'terminal' as const,
          terminal: {
            generationId: 'generation-1',
            generationRequestId: 'request-1',
            status: 'completed' as const,
            updatedAt: '2026-08-25T04:00:00.000Z',
            resultRef: 'r2:terminal',
            markdown: 'done',
            reasoning: '',
            payloadHash: 'payload-hash',
          },
        })),
      },
    });

    const response = await service.cancelRequest(new Request(
      'https://example.test/api/arena/generate-stream',
      {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ generationRequestId: 'request-1' }),
      },
    ));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: 'completed', cancelled: false });
  });

  test('cancel-by-request does not project a durable terminal with another request identity', async () => {
    const store = new MemoryReplayStore();
    store.cancelUnavailable = true;
    const service = createService(store, {
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    }, {
      terminalStore: {
        readOwnedTerminal: vi.fn(async () => null),
        inspectOwnedFinalization: vi.fn(async () => ({
          kind: 'terminal' as const,
          terminal: {
            generationId: 'generation-1',
            generationRequestId: 'request-other',
            status: 'completed' as const,
            updatedAt: '2026-08-25T04:00:00.000Z',
            resultRef: 'r2:must-not-project',
            markdown: 'must not be projected',
            reasoning: '',
            payloadHash: 'payload-hash',
          },
        })),
      },
    });

    const response = await service.cancelRequest(new Request(
      'https://example.test/api/arena/generate-stream',
      {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ generationRequestId: 'request-1' }),
      },
    ));

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      code: 'GENERATION_STATE_UNAVAILABLE',
    });
  });

  test('producer ownership transition failure returns degraded and never calls provider', async () => {
    const store = new MemoryReplayStore();
    store.markRunningUnavailable = true;
    const execute = vi.fn(async () => ({ status: 'completed' as const }));
    const service = createService(store, { execute });

    const response = await service.create(createRequest('request-1'));

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: 'GENERATION_OWNERSHIP_UNAVAILABLE' });
    expect(execute).not.toHaveBeenCalled();
    expect(store.states.get('generation-1')?.terminal).toMatchObject({ status: 'producer_lost', replayUncertain: true });
    expect(store.states.get('generation-1')?.snapshot).toBeNull();
    expect(store.events.get('generation-1')).toEqual([
      expect.objectContaining({
        id: '1-0',
        type: 'error',
        data: expect.objectContaining({
          status: 'producer_lost',
          code: 'PRODUCER_OWNERSHIP_UNAVAILABLE',
        }),
      }),
    ]);
  });

  test('transient replay writes may degrade but never start a second provider', async () => {
    const store = new MemoryReplayStore();
    store.appendUnavailable = true;
    const observeArenaGeneration = vi.fn();
    const execute = vi.fn(async ({ emit }) => {
      await emit({ type: 'markdown', data: { chunk: '仍完成' } });
      return { status: 'completed' as const, resultRef: 'r2://terminal' };
    });
    const service = createService(store, { execute }, {
      observer: { observeArenaGeneration },
    });

    const response = await service.create(createRequest('request-1'));
    await response.text();

    expect(execute).toHaveBeenCalledTimes(1);
    expect(store.states.get('generation-1')?.terminal).toMatchObject({
      status: 'completed',
      resultRef: 'r2://terminal',
    });
    expect(observeArenaGeneration).toHaveBeenCalledWith(expect.objectContaining({
      event: 'redis_degraded',
      generationId: 'generation-1',
    }));
  });

  test('subscriber cancellation does not abort producer or mark it terminal', async () => {
    const store = new MemoryReplayStore();
    const producerSignals: AbortSignal[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const service = createService(store, {
      execute: vi.fn(async ({ signal }) => {
        producerSignals.push(signal);
        await gate;
        return { status: 'completed' as const };
      }),
    });

    const response = await service.create(createRequest('request-1'));
    await response.body?.cancel('reader closed');

    expect(producerSignals[0]?.aborted).toBe(false);
    expect(store.states.get('generation-1')?.terminal).toBeNull();
    release();
  });

  test('explicit cancel is authorized, idempotent, and aborts only the matching producer', async () => {
    const store = new MemoryReplayStore();
    let resolveAbort!: () => void;
    const aborted = new Promise<void>((resolve) => { resolveAbort = resolve; });
    const service = createService(store, {
      execute: vi.fn(async ({ signal }) => {
        signal.addEventListener('abort', resolveAbort, { once: true });
        await aborted;
        return { status: 'cancelled' as const, code: 'USER_CANCELLED' };
      }),
    });
    const response = await service.create(createRequest('request-1'));

    const firstCancel = await service.cancel(new Request(
      'https://example.test/api/arena/generations/generation-1/cancel',
      { method: 'POST' },
    ), { generationId: 'generation-1' });
    const secondCancel = await service.cancel(new Request(
      'https://example.test/api/arena/generations/generation-1/cancel',
      { method: 'POST' },
    ), { generationId: 'generation-1' });

    expect(firstCancel.status).toBe(202);
    expect([200, 202]).toContain(secondCancel.status);
    await aborted;
    await readResponseText(response);
    expect(store.states.get('generation-1')?.terminal?.status).toBe('cancelled');
  });

  test('trusted cancelOwned binds the exact server actor and aborts the active producer once', async () => {
    const store = new MemoryReplayStore();
    let abortCount = 0;
    let resolveAbort!: () => void;
    const aborted = new Promise<void>((resolve) => { resolveAbort = resolve; });
    const resolveActor = vi.fn(async () => ({ actorKey: 'pvp-room:room-1' }));
    const service = createArenaGenerationService({
      store,
      executor: {
        execute: vi.fn(async ({ signal }) => {
          signal.addEventListener('abort', () => {
            abortCount += 1;
            resolveAbort();
          }, { once: true });
          await aborted;
          return { status: 'cancelled' as const, code: 'USER_CANCELLED' };
        }),
      },
      resolveActor,
      deriveGenerationId: async () => 'generation-1',
      now: () => new Date('2026-08-25T04:00:00.000Z'),
      hashPayload: async (payload) => `hash:${JSON.stringify(payload)}`,
    });
    const stream = await service.createParsedSubscription(createRequest('request-trusted-cancel'), {
      generationRequestId: 'request-trusted-cancel', payload: {}, bodyBytes: 0,
      trustedRoomContext: issueArenaGenerationRoomStartContext({ admission: {
        version: ROOM_GENERATION_LEGACY_START_VERSION, roomId: 'room-1', roomEpoch: 'epoch-1',
        hostUserId: 'host-1', hostAccountUserId: 101, generationId: 'generation-1', generationRequestId: 'request-trusted-cancel',
        attempt: 1, configRevision: 0, snapshotDigest: `sha256:${'a'.repeat(64)}`, generationPayloadDigest: null,
        mode: 'classic', startedAt: '2026-08-25T04:00:00.000Z',
      } }),
    });
    if (stream instanceof Response) throw new Error(`Unexpected response ${stream.status}`);
    const resolverCallsBeforeCancel = resolveActor.mock.calls.length;

    await expect(service.cancelOwned({
      actorKey: 'pvp-room:other-room',
      generationId: 'generation-1',
      reason: 'user',
    })).resolves.toEqual({ kind: 'forbidden' });
    const repeated = await service.cancelOwned({
      actorKey: 'pvp-room:room-1',
      generationId: 'generation-1',
      reason: 'user',
    });
    expect(repeated.kind === 'accepted' || repeated.kind === 'terminal').toBe(true);
    await expect(service.cancelOwned({
      actorKey: 'pvp-room:room-1',
      generationId: 'generation-1',
      reason: 'user',
    })).resolves.toEqual({ kind: 'accepted', cancelReason: 'user' });

    await aborted;
    const reader = stream.events.getReader();
    while (!(await reader.read()).done) { /* Drain the terminal replay. */ }
    expect(abortCount).toBe(1);
    expect(resolveActor).toHaveBeenCalledTimes(resolverCallsBeforeCancel);
  });

  test('trusted cancelOwned returns terminal state idempotently without touching another owner', async () => {
    const store = new MemoryReplayStore();
    store.states.set('generation-terminal', {
      actorKey: 'pvp-room:room-1',
      generationId: 'generation-terminal',
      generationRequestId: 'request-terminal',
      payloadHash: 'hash:terminal',
      producerToken: 'producer-terminal',
      status: 'completed',
      lastEventId: null,
      updatedAt: '2026-08-25T04:00:00.000Z',
      leaseExpiresAt: null,
      snapshot: null,
      terminal: {
        status: 'completed',
        resultRef: 'r2://report/terminal',
      },
      cancelRequested: false,
      cancelReason: null,
      preparationSeed: null,
      preparationVersion: null,
    });
    const service = createService(store, {
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    });

    await expect(service.cancelOwned({
      actorKey: 'pvp-room:other-room',
      generationId: 'generation-terminal',
      reason: 'user',
    })).resolves.toEqual({ kind: 'forbidden' });
    await expect(service.cancelOwned({
      actorKey: 'pvp-room:room-1',
      generationId: 'generation-terminal',
      reason: 'user',
    })).resolves.toEqual({ kind: 'terminal', status: 'completed' });
  });

  test('content-policy cancel reaches the matching producer with its fixed reason', async () => {
    const store = new MemoryReplayStore();
    let resolveAbort!: () => void;
    const aborted = new Promise<void>((resolve) => { resolveAbort = resolve; });
    let observedReason: unknown;
    const service = createService(store, {
      execute: vi.fn(async ({ signal }) => {
        signal.addEventListener('abort', () => {
          observedReason = signal.reason;
          resolveAbort();
        }, { once: true });
        await aborted;
        return {
          status: 'cancelled' as const,
          code: signal.reason === 'content_policy'
            ? 'CONTENT_POLICY_CANCELLED'
            : 'USER_CANCELLED',
        };
      }),
    });
    const response = await service.create(createRequest('request-1'));

    const cancelled = await service.cancel(new Request(
      'https://example.test/api/arena/generations/generation-1/cancel',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'content_policy' }),
      },
    ), { generationId: 'generation-1' });

    expect(cancelled.status).toBe(202);
    await aborted;
    await readResponseText(response);
    expect(observedReason).toBe('content_policy');
    expect(store.states.get('generation-1')).toMatchObject({
      cancelRequested: true,
      cancelReason: 'content_policy',
      terminal: { status: 'cancelled', code: 'CONTENT_POLICY_CANCELLED' },
    });
  });

  test('rejects cancel reasons outside the fixed allowlist before mutating producer state', async () => {
    const store = new MemoryReplayStore();
    let resolveAbort!: () => void;
    const aborted = new Promise<void>((resolve) => { resolveAbort = resolve; });
    const service = createService(store, {
      execute: vi.fn(async ({ signal }) => {
        signal.addEventListener('abort', resolveAbort, { once: true });
        await aborted;
        return { status: 'cancelled' as const, code: 'USER_CANCELLED' };
      }),
    });
    const response = await service.create(createRequest('request-1'));

    const invalid = await service.cancel(new Request(
      'https://example.test/api/arena/generations/generation-1/cancel',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'arbitrary-client-value' }),
      },
    ), { generationId: 'generation-1' });
    const invalidStatus = invalid.status;
    const cancelRequestedAfterInvalid = store.states.get('generation-1')?.cancelRequested;
    const cleanup = await service.cancel(new Request(
      'https://example.test/api/arena/generations/generation-1/cancel',
      { method: 'POST' },
    ), { generationId: 'generation-1' });
    expect([200, 202]).toContain(cleanup.status);
    await aborted;
    await readResponseText(response);

    expect(invalidStatus).toBe(400);
    expect(cancelRequestedAfterInvalid).toBe(false);
    await expect(invalid.json()).resolves.toMatchObject({ code: 'GENERATION_CANCEL_REASON_INVALID' });
  });

  test('rejects an oversized cancel body before mutating producer state', async () => {
    const store = new MemoryReplayStore();
    let resolveAbort!: () => void;
    const aborted = new Promise<void>((resolve) => { resolveAbort = resolve; });
    const service = createService(store, {
      execute: vi.fn(async ({ signal }) => {
        signal.addEventListener('abort', resolveAbort, { once: true });
        await aborted;
        return { status: 'cancelled' as const, code: 'USER_CANCELLED' };
      }),
    });
    const response = await service.create(createRequest('request-1'));

    const oversized = await service.cancel(new Request(
      'https://example.test/api/arena/generations/generation-1/cancel',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'user', padding: 'x'.repeat(2_048) }),
      },
    ), { generationId: 'generation-1' });
    const oversizedStatus = oversized.status;
    const cancelRequestedAfterOversized = store.states.get('generation-1')?.cancelRequested;
    await service.cancel(new Request(
      'https://example.test/api/arena/generations/generation-1/cancel',
      { method: 'POST' },
    ), { generationId: 'generation-1' });
    await aborted;
    await readResponseText(response);

    expect(oversizedStatus).toBe(413);
    expect(cancelRequestedAfterOversized).toBe(false);
    await expect(oversized.json()).resolves.toMatchObject({
      code: 'GENERATION_CANCEL_REQUEST_TOO_LARGE',
    });
  });

  test('cancels a pending handshake by actor-scoped request id', async () => {
    const store = new MemoryReplayStore();
    let resolveAbort!: () => void;
    const aborted = new Promise<void>((resolve) => { resolveAbort = resolve; });
    const service = createService(store, {
      execute: vi.fn(async ({ signal }) => {
        signal.addEventListener('abort', resolveAbort, { once: true });
        await aborted;
        return { status: 'cancelled' as const, code: 'USER_CANCELLED' };
      }),
    });
    const stream = await service.create(createRequest('request-pending-cancel'));

    const cancelled = await service.cancelRequest(new Request(
      'https://example.test/api/arena/generate-stream',
      {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ generationRequestId: 'request-pending-cancel' }),
      },
    ));

    expect(cancelled.status).toBe(202);
    await aborted;
    await stream.text();
    expect(store.states.get('generation-1')?.cancelRequested).toBe(true);
  });

  test('cancel accepted before markRunning prevents any Provider execution', async () => {
    const store = new MemoryReplayStore();
    store.cancelBeforeMarkRunning = true;
    const execute = vi.fn(async () => ({ status: 'completed' as const }));
    const service = createService(store, { execute });

    const stream = await service.create(createRequest('request-cancel-before-running'));

    expect(await stream.text()).toContain('"status":"cancelled"');
    expect(execute).not.toHaveBeenCalled();
    expect(store.states.get('generation-1')?.terminal?.status).toBe('cancelled');
  });

  test('content-policy cancel routed to another instance preserves its reason through heartbeat', async () => {
    vi.useFakeTimers();
    try {
      const store = new MemoryReplayStore();
      let resolveAbort!: () => void;
      const aborted = new Promise<void>((resolve) => { resolveAbort = resolve; });
      let observedReason: unknown;
      const producer = createService(store, {
        execute: vi.fn(async ({ signal }) => {
          signal.addEventListener('abort', () => {
            observedReason = signal.reason;
            resolveAbort();
          }, { once: true });
          await aborted;
          return { status: 'cancelled' as const, code: 'CONTENT_POLICY_CANCELLED' };
        }),
      }, { heartbeatIntervalMs: 10 });
      const remoteInstance = createService(store, {
        execute: vi.fn(async () => ({ status: 'completed' as const })),
      }, { heartbeatIntervalMs: 10 });
      const response = await producer.create(createRequest('request-1'));

      const cancel = await remoteInstance.cancel(new Request(
        'https://example.test/api/arena/generations/generation-1/cancel',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reason: 'content_policy' }),
        },
      ), { generationId: 'generation-1' });
      expect(cancel.status).toBe(202);
      await vi.advanceTimersByTimeAsync(10);
      await aborted;
      await readResponseText(response);

      expect(observedReason).toBe('content_policy');
      expect(store.states.get('generation-1')?.terminal).toMatchObject({
        status: 'cancelled',
        code: 'CONTENT_POLICY_CANCELLED',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  test('batches consecutive deltas and writes a complete snapshot before terminal close', async () => {
    const store = new MemoryReplayStore();
    const service = createService(store, {
      execute: vi.fn(async ({ emit }) => {
        await emit({ type: 'markdown', data: { chunk: 'A' } });
        await emit({ type: 'markdown', data: { chunk: 'B' } });
        await emit({ type: 'reasoning', data: { chunk: 'R' } });
        await emit({ type: 'reasoning_done', data: {} });
        return { status: 'completed' as const, resultRef: 'r2://report/1' };
      }),
    });

    const response = await service.create(createRequest('request-1'));
    await readResponseText(response);

    expect(store.appendBatches.map((batch) => batch.map((event) => event.type))).toEqual([
      ['markdown'],
      ['reasoning'],
      ['reasoning_done'],
    ]);
    expect(store.events.get('generation-1')?.[0]).toMatchObject({
      type: 'markdown',
      data: { chunk: 'AB' },
    });
    expect(store.states.get('generation-1')?.snapshot).toMatchObject({
      status: 'completed',
      markdown: 'AB',
      reasoning: 'R',
      terminalResultRef: 'r2://report/1',
    });
    expect(store.states.get('generation-1')?.snapshot?.lastEventId).toBe('4-0');
    expect(store.events.get('generation-1')?.at(-1)).toMatchObject({
      type: 'done',
      data: { status: 'completed', resultRef: 'r2://report/1' },
    });
  });

  test('projects internal telemetry into the client-facing aiModel contract on create and replay', async () => {
    const store = new MemoryReplayStore();
    const service = createService(store, {
      execute: vi.fn(async ({ emit }) => {
        await emit({ type: 'markdown', data: { chunk: 'A' } });
        await emit({
          type: 'telemetry',
          data: {
            model: 'gemini-x',
            providerName: 'google',
            providerType: 'google',
            providerIndex: 0,
            attempt: 1,
            finishReason: 'stop',
            reasoning: { status: 'complete' },
            usage: { promptTokens: 10, completionTokens: 5 },
          },
        });
        return { status: 'completed' as const, resultRef: 'r2://report/1' };
      }),
    });

    const createResponse = await service.create(createRequest('request-1'));
    const createBody = await readResponseText(createResponse);
    const replayResponse = await service.resume(new Request(
      'https://example.test/api/arena/generations/generation-1/stream',
    ), { generationId: 'generation-1' });
    const replayBody = await readResponseText(replayResponse);

    for (const body of [createBody, replayBody]) {
      const telemetryBlock = body
        .split('\n\n')
        .map((block) => parseGenerationSseBlock(block))
        .find((block) => block?.event === 'telemetry');
      expect(telemetryBlock).not.toBeNull();
      expect(JSON.parse(telemetryBlock!.data)).toEqual({
        version: 1,
        aiModel: 'gemini-x',
        usage: { promptTokens: 10, completionTokens: 5 },
      });
    }
    expect(createBody).not.toContain('providerName');
    expect(replayBody).not.toContain('providerName');
  });

  test('telemetry client projection is idempotent and preserves payloads without a model field', () => {
    const clientFacing = {
      version: 1,
      aiModel: 'model-a',
      usage: { totalTokens: 42 },
      narrativeHistoryReadCount: 3,
    };
    expect(projectArenaTelemetryForClient(clientFacing)).toEqual(clientFacing);
    expect(projectArenaTelemetryForClient({
      model: 'model-a',
      narrativeHistoryReadCount: 3,
      usage: { totalTokens: 42 },
    })).toEqual(clientFacing);
    expect(projectArenaTelemetryForClient({ errorClass: 'Error' })).toEqual({ errorClass: 'Error' });
    expect(projectArenaTelemetryForClient({})).toEqual({});
    expect(projectArenaTelemetryForClient(null)).toBeNull();
    expect(projectArenaTelemetryForClient({ model: '  ' })).toEqual({ version: 1 });
  });

  test('projects snapshot bootstrap telemetry into the client contract on window-lost replay', async () => {
    const store = new MemoryReplayStore();
    const service = createService(store, {
      execute: vi.fn(async ({ emit }) => {
        await emit({ type: 'markdown', data: { chunk: 'A' } });
        await emit({
          type: 'telemetry',
          data: {
            model: 'gemini-x',
            providerName: 'google',
            providerType: 'google',
            attempt: 2,
            reasoning: { status: 'complete' },
            usage: { promptTokens: 10, completionTokens: 5 },
            narrativeHistoryReadCount: 2,
          },
        });
        return { status: 'completed' as const, resultRef: 'r2://report/1' };
      }),
    });

    const createResponse = await service.create(createRequest('request-1'));
    await readResponseText(createResponse);
    const replayResponse = await service.resume(new Request(
      'https://example.test/api/arena/generations/generation-1/stream?after=999-0',
    ), { generationId: 'generation-1' });
    const replayBody = await readResponseText(replayResponse);

    const snapshotBlock = replayBody
      .split('\n\n')
      .map((block) => parseGenerationSseBlock(block))
      .find((block) => block?.event === 'snapshot');
    expect(snapshotBlock).not.toBeNull();
    expect(JSON.parse(snapshotBlock!.data)).toMatchObject({
      status: 'completed',
      telemetry: {
        version: 1,
        aiModel: 'gemini-x',
        usage: { promptTokens: 10, completionTokens: 5 },
        narrativeHistoryReadCount: 2,
      },
    });
    expect(replayBody).not.toContain('providerName');
    expect(replayBody).not.toContain('"model"');
  });

  test('projects telemetry on the running snapshot bootstrap path before a terminal exists', async () => {
    const store = new MemoryReplayStore();
    await store.reserve({
      actorKey: 'user:42',
      generationRequestId: 'request-running-bootstrap',
      generationId: 'generation-1',
      payloadHash: 'hash:{"value":"same"}',
      producerToken: 'producer-1',
      now: '2026-08-25T04:00:00.000Z',
      leaseExpiresAt: '2026-08-25T04:02:00.000Z',
    });
    await store.markRunning({
      generationId: 'generation-1',
      producerToken: 'producer-1',
      now: '2026-08-25T04:00:00.000Z',
      leaseExpiresAt: '2026-08-25T04:02:00.000Z',
    });
    await store.writeSnapshot({
      generationId: 'generation-1',
      producerToken: 'producer-1',
      now: '2026-08-25T04:00:01.000Z',
      snapshot: {
        status: 'running',
        markdown: '部分正文',
        reasoning: '部分思考',
        telemetry: {
          model: 'gemini-x',
          providerName: 'google',
          usage: { promptTokens: 7, completionTokens: 3 },
        },
        lastEventId: '7-0',
        updatedAt: '2026-08-25T04:00:01.000Z',
      },
    });
    const service = createService(store, {
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    });

    const replayResponse = await service.resume(new Request(
      'https://example.test/api/arena/generations/generation-1/stream?after=999-0',
    ), { generationId: 'generation-1' });
    const replayBody = await readResponseText(replayResponse);

    const snapshotBlock = replayBody
      .split('\n\n')
      .map((block) => parseGenerationSseBlock(block))
      .find((block) => block?.event === 'snapshot');
    expect(snapshotBlock).not.toBeNull();
    expect(JSON.parse(snapshotBlock!.data)).toMatchObject({
      status: 'running',
      telemetry: {
        version: 1,
        aiModel: 'gemini-x',
        usage: { promptTokens: 7, completionTokens: 3 },
      },
    });
    expect(replayBody).not.toContain('providerName');
    expect(replayBody).not.toContain('"model"');
  });

  test('flushes a delta batch early when its byte budget is reached', async () => {
    const store = new MemoryReplayStore();
    let observedAppendCount = 0;
    const service = createService(store, {
      execute: vi.fn(async ({ emit }) => {
        await emit({ type: 'markdown', data: { chunk: 'AB' } });
        await emit({ type: 'markdown', data: { chunk: 'CD' } });
        observedAppendCount = store.appendBatches.length;
        return { status: 'completed' as const };
      }),
    }, { deltaFlushBytes: 4, deltaFlushIntervalMs: 60_000 });

    const response = await service.create(createRequest('request-1'));
    await readResponseText(response);

    expect(observedAppendCount).toBe(1);
    expect(store.events.get('generation-1')?.[0]).toMatchObject({
      type: 'markdown',
      data: { chunk: 'ABCD' },
    });
  });

  test('默认以 512 bytes 提前刷出 delta，避免长文本积压', async () => {
    const store = new MemoryReplayStore();
    let observedAppendCount = 0;
    const service = createService(store, {
      execute: vi.fn(async ({ emit }) => {
        await emit({ type: 'markdown', data: { chunk: 'A'.repeat(512) } });
        observedAppendCount = store.appendBatches.length;
        return { status: 'completed' as const };
      }),
    }, { productionDeltaDefaults: true });

    const response = await service.create(createRequest('request-default-byte-flush'));
    await readResponseText(response);

    expect(observedAppendCount).toBe(1);
  });

  test('默认在 40 ms 刷出小 delta，不等到生成结束', async () => {
    const store = new MemoryReplayStore();
    let observedAppendCount = 0;
    const service = createService(store, {
      execute: vi.fn(async ({ emit }) => {
        await emit({ type: 'markdown', data: { chunk: 'A' } });
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
        observedAppendCount = store.appendBatches.length;
        return { status: 'completed' as const };
      }),
    }, { productionDeltaDefaults: true });

    const response = await service.create(createRequest('request-default-time-flush'));
    await readResponseText(response);

    expect(observedAppendCount).toBe(1);
  });

  test('阻塞读空批次后不再额外等待完整 replay poll 周期', async () => {
    class OneEmptyReadReplayStore extends MemoryReplayStore {
      private returnEmptyOnce = true;

      override async readAfter(input: Parameters<GenerationReplayStore['readAfter']>[0]) {
        if (this.returnEmptyOnce) {
          this.returnEmptyOnce = false;
          return { kind: 'events' as const, events: [] };
        }
        return super.readAfter(input);
      }
    }

    const store = new OneEmptyReadReplayStore();
    const service = createService(store, {
      execute: vi.fn(async ({ emit }) => {
        await new Promise<void>((resolve) => setTimeout(resolve, 20));
        await emit({ type: 'markdown', data: { chunk: 'A' } });
        return { status: 'completed' as const };
      }),
    }, {
      deltaFlushBytes: 1,
      deltaFlushIntervalMs: 60_000,
      replayPollMs: 1_000,
    });

    const startedAt = performance.now();
    const response = await service.create(createRequest('request-no-double-poll'));
    await readResponseText(response);

    expect(performance.now() - startedAt).toBeLessThan(300);
  });

  test('高频 delta 保留细粒度 event，但按独立预算合并运行中全量 snapshot', async () => {
    const store = new MemoryReplayStore();
    const service = createService(store, {
      execute: vi.fn(async ({ emit }) => {
        for (let index = 0; index < 5; index += 1) {
          await emit({ type: 'markdown', data: { chunk: 'ABCD' } });
        }
        return { status: 'completed' as const };
      }),
    }, {
      deltaFlushBytes: 4,
      deltaFlushIntervalMs: 60_000,
      snapshotFlushBytes: 16,
      snapshotFlushIntervalMs: 60_000,
    });

    const response = await service.create(createRequest('request-snapshot-budget'));
    await readResponseText(response);

    expect(store.appendBatches).toHaveLength(5);
    expect(store.writeSnapshotCalls).toBe(2);
    expect(store.states.get('generation-1')?.snapshot).toMatchObject({
      status: 'completed',
      markdown: 'ABCD'.repeat(5),
    });
  });

  test('Provider 安全诊断进入 live/replay error event，但 observation 保持低基数', async () => {
    const store = new MemoryReplayStore();
    const observeArenaGeneration = vi.fn();
    const service = createService(store, {
      execute: vi.fn(async () => ({
        status: 'failed' as const,
        code: 'AI_UPSTREAM_REQUEST_FAILED',
        publicError: {
          code: 'AI_UPSTREAM_REQUEST_FAILED' as const,
          message: 'AI_APICallError: 余额不足（HTTP 402）',
          upstreamStatus: 402,
          upstreamRequestId: 'req-arena-replay-402',
        },
      })),
    }, {
      observer: { observeArenaGeneration },
    });

    const first = await service.create(createRequest('request-provider-error'));
    const firstBody = await first.text();
    const replay = await service.resume(new Request(
      'https://example.test/api/arena/generations/generation-1/stream',
    ), { generationId: 'generation-1' });
    const replayBody = await replay.text();
    const windowLost = await service.resume(new Request(
      'https://example.test/api/arena/generations/generation-1/stream?after=999-0',
    ), { generationId: 'generation-1' });
    const windowLostBody = await windowLost.text();

    for (const body of [firstBody, replayBody, windowLostBody]) {
      expect(body).toContain('AI_APICallError: 余额不足（HTTP 402）');
      expect(body).toContain('"code":"AI_UPSTREAM_REQUEST_FAILED"');
      expect(body).toContain('"upstreamStatus":402');
      expect(body).toContain('req-arena-replay-402');
    }
    expect(store.states.get('generation-1')?.terminal).toMatchObject({
      status: 'failed',
      code: 'AI_UPSTREAM_REQUEST_FAILED',
      publicError: { upstreamStatus: 402 },
    });
    expect(JSON.stringify(observeArenaGeneration.mock.calls)).not.toContain('余额不足');
  });

  test('compacts an oversized completed Redis snapshot without dropping Markdown', async () => {
    const store = new MemoryReplayStore();
    const observeArenaGeneration = vi.fn();
    const service = createService(store, {
      execute: vi.fn(async ({ emit }) => {
        await emit({ type: 'markdown', data: { chunk: '完整正文' } });
        await emit({ type: 'reasoning', data: { chunk: 'R'.repeat(1_024) } });
        await emit({ type: 'telemetry', data: { trace: 'T'.repeat(1_024) } });
        return { status: 'completed' as const, resultRef: 'r2://report/compact' };
      }),
    }, {
      snapshotMaxBytes: 512,
      observer: { observeArenaGeneration },
    });

    const response = await service.create(createRequest('request-1'));
    await response.text();

    const state = store.states.get('generation-1');
    expect(state?.snapshot).toMatchObject({
      status: 'completed',
      markdown: '完整正文',
      reasoning: '',
      telemetry: null,
      terminalResultRef: 'r2://report/compact',
      lastEventId: state?.lastEventId,
    });
    expect(observeArenaGeneration).toHaveBeenCalledWith(expect.objectContaining({
      event: 'redis_degraded',
      operation: 'snapshot_budget',
    }));
  });

  test('clears a completed Redis snapshot when Markdown alone exceeds the byte budget', async () => {
    const store = new MemoryReplayStore();
    const observeArenaGeneration = vi.fn();
    let finalized = false;
    const terminalStore: ArenaGenerationTerminalStore = {
      readOwnedTerminal: vi.fn(async () => finalized ? ({
        generationId: 'generation-1',
        generationRequestId: 'request-1',
        status: 'completed' as const,
        updatedAt: '2026-08-25T04:00:00.000Z',
        resultRef: 'r2://report/large',
        markdown: 'X'.repeat(512),
        reasoning: '',
        payloadHash: 'hash:{"value":"same"}',
        contentAvailable: true,
      }) : null),
    };
    const service = createService(store, {
      execute: vi.fn(async ({ emit }) => {
        await emit({ type: 'markdown', data: { chunk: 'X'.repeat(512) } });
        finalized = true;
        return { status: 'completed' as const, resultRef: 'r2://report/large' };
      }),
    }, {
      snapshotMaxBytes: 256,
      observer: { observeArenaGeneration },
      terminalStore,
    });

    const response = await service.create(createRequest('request-1'));
    await response.text();

    expect(store.states.get('generation-1')?.snapshot).toBeNull();
    expect(observeArenaGeneration).toHaveBeenCalledWith(expect.objectContaining({
      event: 'redis_degraded',
      operation: 'snapshot_budget',
    }));
    await expect(service.readOwnedProjection({
      actorKey: 'user:42',
      generationId: 'generation-1',
    })).resolves.toMatchObject({
      kind: 'found',
      projection: {
        status: 'completed',
        markdown: 'X'.repeat(512),
        finalAuthoritative: true,
        resultAvailable: true,
      },
    });
    expect(terminalStore.readOwnedTerminal).toHaveBeenCalledWith({
      actorKey: 'user:42',
      generationId: 'generation-1',
    });
  });

  test('latches a running snapshot budget overflow instead of reserializing every later delta', async () => {
    const store = new MemoryReplayStore();
    const observeArenaGeneration = vi.fn();
    const service = createService(store, {
      execute: vi.fn(async ({ emit }) => {
        await emit({ type: 'markdown', data: { chunk: 'X'.repeat(300) } });
        await emit({ type: 'markdown', data: { chunk: 'Y'.repeat(300) } });
        await emit({ type: 'markdown', data: { chunk: 'Z'.repeat(300) } });
        return { status: 'completed' as const };
      }),
    }, {
      deltaFlushBytes: 1,
      snapshotFlushBytes: 1,
      snapshotMaxBytes: 256,
      observer: { observeArenaGeneration },
    });

    const response = await service.create(createRequest('request-snapshot-overflow-latch'));
    await response.text();

    const budgetObservations = observeArenaGeneration.mock.calls.filter(([observation]) => (
      observation.event === 'redis_degraded' && observation.operation === 'snapshot_budget'
    ));
    expect(budgetObservations).toHaveLength(2);
    expect(store.writeSnapshotCalls).toBe(0);
  });

  test('oversized failed terminal clears the old running partial and keeps bounded terminal evidence', async () => {
    const store = new MemoryReplayStore();
    const service = createService(store, {
      execute: vi.fn(async ({ emit }) => {
        await emit({ type: 'markdown', data: { chunk: 'small-running-partial' } });
        await emit({ type: 'telemetry', data: { phase: 'after-small' } });
        await emit({ type: 'markdown', data: { chunk: 'X'.repeat(512) } });
        return { status: 'failed' as const, code: 'GENERATION_FAILED' };
      }),
    }, { snapshotMaxBytes: 256 });

    const response = await service.create(createRequest('request-1'));
    await response.text();

    const state = store.states.get('generation-1');
    expect(state).toMatchObject({
      status: 'failed',
      terminal: { status: 'failed', code: 'GENERATION_FAILED' },
      snapshot: {
        status: 'failed',
        markdown: '',
        reasoning: '',
      },
    });
    expect(state?.snapshot?.markdown).not.toContain('small-running-partial');
    await expect(service.readOwnedProjection({
      actorKey: 'user:42',
      generationId: 'generation-1',
    })).resolves.toMatchObject({
      kind: 'found',
      projection: {
        status: 'failed',
        markdown: '',
        errorCode: 'GENERATION_FAILED',
      },
    });
  });

  test('expired producer lease reconciles to producer_lost and never starts another provider', async () => {
    const store = new MemoryReplayStore();
    await store.reserve({
      actorKey: 'user:42',
      generationRequestId: 'request-1',
      generationId: 'generation-1',
      payloadHash: 'payload-hash',
      producerToken: 'producer-token-1',
      now: '2026-08-25T03:00:00.000Z',
      leaseExpiresAt: '2026-08-25T03:01:00.000Z',
    });
    await store.markRunning({
      generationId: 'generation-1',
      producerToken: 'producer-token-1',
      now: '2026-08-25T03:00:00.000Z',
      leaseExpiresAt: '2026-08-25T03:01:00.000Z',
    });
    const execute = vi.fn(async () => ({ status: 'completed' as const }));
    const terminalStore: ArenaGenerationTerminalStore = {
      readOwnedTerminal: vi.fn(async () => null),
      reconcileExpiredLease: vi.fn(async (input) => ({
        generationId: input.generationId,
        generationRequestId: input.generationRequestId,
        status: 'producer_lost' as const,
        updatedAt: input.updatedAt,
        resultRef: null,
        markdown: '',
        reasoning: '',
        payloadHash: input.payloadHash,
      })),
    };
    const service = createService(store, { execute }, { terminalStore });

    const response = await service.status(new Request(
      'https://example.test/api/arena/generations/generation-1',
    ), { generationId: 'generation-1' });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: 'producer_lost', resumable: false });
    expect(terminalStore.reconcileExpiredLease).toHaveBeenCalledOnce();
    expect(execute).not.toHaveBeenCalled();
    const durable = await store.readState({
      actorKey: 'user:42',
      generationId: 'generation-1',
    });
    const events = await store.readAfter({
      generationId: 'generation-1',
      after: null,
      blockMs: 0,
    });
    expect(durable).toMatchObject({
      status: 'producer_lost',
      leaseExpiresAt: null,
      terminal: { status: 'producer_lost', replayUncertain: true },
      snapshot: null,
    });
    expect(events.events).toEqual([
      expect.objectContaining({
        type: 'error',
        data: expect.objectContaining({
          status: 'producer_lost',
          code: 'PRODUCER_OWNERSHIP_LOST',
        }),
      }),
    ]);
    expect(durable?.lastEventId).toBe(events.events[0]?.id);
    const resumed = await service.resume(new Request('https://example.test/resume'), { generationId: 'generation-1' });
    expect(resumed.status).toBe(200);
    const replay = await resumed.text();
    expect(replay).toContain('producer_lost');
    expect(replay).not.toContain('event: snapshot');
  });

  test('expired producer lease stays unavailable when durable terminal commit fails', async () => {
    const store = new MemoryReplayStore();
    await store.reserve({
      actorKey: 'user:42',
      generationRequestId: 'request-1',
      generationId: 'generation-1',
      payloadHash: 'payload-hash',
      producerToken: 'producer-token-1',
      now: '2026-08-25T03:00:00.000Z',
      leaseExpiresAt: '2026-08-25T03:01:00.000Z',
    });
    await store.markRunning({
      generationId: 'generation-1',
      producerToken: 'producer-token-1',
      now: '2026-08-25T03:00:00.000Z',
      leaseExpiresAt: '2026-08-25T03:01:00.000Z',
    });
    store.markTerminal = vi.fn(async () => {
      throw new Error('redis terminal unavailable');
    });
    const execute = vi.fn(async () => ({ status: 'completed' as const }));
    const service = createService(store, { execute }, {
      terminalStore: {
        readOwnedTerminal: vi.fn(async () => null),
        reconcileExpiredLease: vi.fn(async (input) => ({
          generationId: input.generationId,
          generationRequestId: input.generationRequestId,
          status: 'producer_lost' as const,
          updatedAt: input.updatedAt,
          resultRef: null,
          markdown: '',
          reasoning: '',
          payloadHash: input.payloadHash,
        })),
      },
    });

    const response = await service.status(new Request(
      'https://example.test/api/arena/generations/generation-1',
    ), { generationId: 'generation-1' });

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      code: 'GENERATION_TERMINAL_RECONCILIATION_PENDING',
    });
    expect(execute).not.toHaveBeenCalled();
  });

  test('existing durable terminal stays unavailable when Redis adoption commit fails', async () => {
    const store = new MemoryReplayStore();
    await store.reserve({
      actorKey: 'user:42',
      generationRequestId: 'request-1',
      generationId: 'generation-1',
      payloadHash: 'payload-hash',
      producerToken: 'producer-token-1',
      now: '2026-08-25T03:00:00.000Z',
      leaseExpiresAt: '2026-08-25T03:01:00.000Z',
    });
    await store.markRunning({
      generationId: 'generation-1',
      producerToken: 'producer-token-1',
      now: '2026-08-25T03:00:00.000Z',
      leaseExpiresAt: '2026-08-25T03:01:00.000Z',
    });
    store.markTerminal = vi.fn(async () => {
      throw new Error('redis terminal unavailable');
    });
    const reconcileExpiredLease = vi.fn(async () => {
      throw new Error('existing durable terminal must not be overwritten');
    });
    const service = createService(store, {
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    }, {
      terminalStore: {
        readOwnedTerminal: vi.fn(async () => ({
          generationId: 'generation-1',
          generationRequestId: 'request-1',
          status: 'completed' as const,
          updatedAt: '2026-08-25T03:30:00.000Z',
          resultRef: 'r2:terminal',
          markdown: 'durable completed report',
          reasoning: '',
          payloadHash: 'payload-hash',
          contentAvailable: true,
        })),
        reconcileExpiredLease,
      },
    });

    const response = await service.status(new Request(
      'https://example.test/api/arena/generations/generation-1',
    ), { generationId: 'generation-1' });

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      code: 'GENERATION_TERMINAL_RECONCILIATION_PENDING',
    });
    expect(reconcileExpiredLease).not.toHaveBeenCalled();
  });

  test('expired lease adoption fails closed when the terminal event cannot be read back', async () => {
    const store = new MemoryReplayStore();
    await store.reserve({
      actorKey: 'user:42',
      generationRequestId: 'request-1',
      generationId: 'generation-1',
      payloadHash: 'payload-hash',
      producerToken: 'producer-token-1',
      now: '2026-08-25T03:00:00.000Z',
      leaseExpiresAt: '2026-08-25T03:01:00.000Z',
    });
    await store.markRunning({
      generationId: 'generation-1',
      producerToken: 'producer-token-1',
      now: '2026-08-25T03:00:00.000Z',
      leaseExpiresAt: '2026-08-25T03:01:00.000Z',
    });
    vi.spyOn(store, 'readEvent').mockResolvedValue(null);
    const service = createService(store, {
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    }, {
      terminalStore: {
        readOwnedTerminal: vi.fn(async () => ({
          generationId: 'generation-1',
          generationRequestId: 'request-1',
          status: 'completed' as const,
          updatedAt: '2026-08-25T03:30:00.000Z',
          resultRef: 'r2:terminal',
          markdown: 'durable completed report',
          reasoning: '',
          payloadHash: 'payload-hash',
          contentAvailable: true,
        })),
      },
    });

    const response = await service.status(new Request(
      'https://example.test/api/arena/generations/generation-1',
    ), { generationId: 'generation-1' });

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      code: 'GENERATION_TERMINAL_RECONCILIATION_PENDING',
    });
  });

  test('concurrent terminal lease claim reloads the committed terminal evidence', async () => {
    const store = new MemoryReplayStore();
    await store.reserve({
      actorKey: 'user:42',
      generationRequestId: 'request-1',
      generationId: 'generation-1',
      payloadHash: 'payload-hash',
      producerToken: 'producer-token-1',
      now: '2026-08-25T03:00:00.000Z',
      leaseExpiresAt: '2026-08-25T03:01:00.000Z',
    });
    await store.markRunning({
      generationId: 'generation-1',
      producerToken: 'producer-token-1',
      now: '2026-08-25T03:00:00.000Z',
      leaseExpiresAt: '2026-08-25T03:01:00.000Z',
    });
    await store.writeSnapshot({
      generationId: 'generation-1',
      producerToken: 'producer-token-1',
      snapshot: {
        status: 'running',
        markdown: 'stale running preview',
        reasoning: '',
        lastEventId: null,
        updatedAt: '2026-08-25T03:00:00.000Z',
      },
      now: '2026-08-25T03:00:00.000Z',
    });
    vi.spyOn(store, 'claimLeaseExpiry').mockImplementation(async () => {
      await store.markTerminal({
        generationId: 'generation-1',
        producerToken: 'producer-token-1',
        terminal: { status: 'completed', resultRef: 'r2:terminal' },
        terminalEvent: {
          type: 'done',
          data: { ok: true, status: 'completed', resultRef: 'r2:terminal' },
        },
        terminalSnapshot: {
          status: 'completed',
          markdown: 'durable completed report',
          reasoning: '',
          lastEventId: null,
          updatedAt: '2026-08-25T03:30:00.000Z',
          terminalResultRef: 'r2:terminal',
        },
        now: '2026-08-25T03:30:00.000Z',
      });
      return { kind: 'terminal' as const, status: 'completed' as const };
    });
    const readOwnedTerminal = vi.fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValue({
        generationId: 'generation-1',
        generationRequestId: 'request-1',
        status: 'completed' as const,
        updatedAt: '2026-08-25T03:30:00.000Z',
        resultRef: 'r2:terminal',
        markdown: 'durable completed report',
        reasoning: '',
        payloadHash: 'payload-hash',
        contentAvailable: true,
        roomSafeResult: {
          version: 1,
          format: 'stream-markdown',
          mode: 'classic',
          report: { headline: '权威标题' },
          providerDiagnostic: 'must-be-presanitized-by-terminal-adapter',
        },
      });
    const service = createService(store, {
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    }, { terminalStore: { readOwnedTerminal } });

    const projection = await service.readOwnedProjection({
      actorKey: 'user:42',
      generationId: 'generation-1',
    });

    expect(projection).toEqual({
      kind: 'found',
      projection: expect.objectContaining({
        status: 'completed',
        markdown: 'durable completed report',
        resumeCursor: '1-0',
        finalAuthoritative: true,
        resultAvailable: true,
        roomSafeResult: {
          version: 1,
          format: 'stream-markdown',
          mode: 'classic',
          report: { headline: '权威标题' },
          providerDiagnostic: 'must-be-presanitized-by-terminal-adapter',
        },
      }),
    });
    expect(readOwnedTerminal).toHaveBeenCalledTimes(2);
  });

  test('completed owned projection reloads the durable Room-safe result after service recovery', async () => {
    const store = new MemoryReplayStore();
    const readOwnedTerminal = vi.fn(async () => ({
      generationId: 'generation-1',
      generationRequestId: 'request-1',
      status: 'completed' as const,
      updatedAt: '2026-08-25T03:30:00.000Z',
      resultRef: 'r2:terminal',
      markdown: 'durable completed report',
      reasoning: '',
      payloadHash: 'hash:{"value":"same"}',
      contentAvailable: true,
      roomSafeResult: { version: 1, format: 'stream-markdown', mode: 'classic' },
    }));
    const service = createService(store, {
      execute: vi.fn(async ({ emit }) => {
        await emit({ type: 'markdown', data: { chunk: 'durable completed report' } });
        return { status: 'completed' as const, resultRef: 'r2:terminal' };
      }),
    }, { terminalStore: { readOwnedTerminal } });
    const response = await service.create(createRequest('request-1'));
    await response.text();

    await expect(service.readOwnedProjection({
      actorKey: 'user:42',
      generationId: 'generation-1',
    })).resolves.toMatchObject({
      kind: 'found',
      projection: {
        status: 'completed',
        roomSafeResult: { version: 1, format: 'stream-markdown', mode: 'classic' },
      },
    });
    expect(readOwnedTerminal).toHaveBeenCalledWith({
      generationId: 'generation-1',
      actorKey: 'user:42',
    });
  });

  test('expired Redis lease adopts a durable completed finalization instead of overwriting it', async () => {
    const store = new MemoryReplayStore();
    await store.reserve({
      actorKey: 'user:42',
      generationRequestId: 'request-1',
      generationId: 'generation-1',
      payloadHash: 'payload-hash',
      producerToken: 'producer-token-1',
      now: '2026-08-25T03:00:00.000Z',
      leaseExpiresAt: '2026-08-25T03:01:00.000Z',
    });
    await store.markRunning({
      generationId: 'generation-1',
      producerToken: 'producer-token-1',
      now: '2026-08-25T03:00:00.000Z',
      leaseExpiresAt: '2026-08-25T03:01:00.000Z',
    });
    await store.appendEvents({
      generationId: 'generation-1',
      producerToken: 'producer-token-1',
      events: Array.from({ length: 300 }, (_, index) => ({
        type: 'markdown',
        data: { chunk: `${index}` },
      })),
      now: '2026-08-25T03:00:30.000Z',
    });
    const boundedReplayRead = vi.spyOn(store, 'readAfter').mockRejectedValue(
      new Error('terminal verification must use an exact event-id read'),
    );
    const terminalStore: ArenaGenerationTerminalStore = {
      readOwnedTerminal: vi.fn(async () => ({
        generationId: 'generation-1',
        generationRequestId: 'request-1',
        status: 'completed' as const,
        updatedAt: '2026-08-25T03:30:00.000Z',
        resultRef: 'r2:terminal',
        markdown: 'durable completed report',
        reasoning: 'R'.repeat(1_024),
        payloadHash: 'payload-hash',
        contentAvailable: true,
      })),
      reconcileExpiredLease: vi.fn(async () => {
        throw new Error('existing durable terminal must be adopted directly');
      }),
    };
    const service = createService(store, {
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    }, { snapshotMaxBytes: 512, terminalStore });

    const response = await service.status(new Request(
      'https://example.test/api/arena/generations/generation-1',
    ), { generationId: 'generation-1' });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: 'completed', resumable: false });
    expect(store.states.get('generation-1')?.terminal).toMatchObject({
      status: 'completed',
      resultRef: 'r2:terminal',
      replayUncertain: true,
    });
    expect(store.states.get('generation-1')?.snapshot).toBeNull();
    expect(store.events.get('generation-1')).toHaveLength(301);
    expect(store.events.get('generation-1')?.at(-1)).toEqual(expect.objectContaining({
      id: '301-0',
      type: 'done',
      data: expect.objectContaining({ status: 'completed', ok: true }),
    }));
    expect(boundedReplayRead).not.toHaveBeenCalled();
    expect(terminalStore.reconcileExpiredLease).not.toHaveBeenCalled();
  });

  test('expired Redis lease adopts a durable cancelled finalization with exact terminal code', async () => {
    const store = new MemoryReplayStore();
    await store.reserve({
      actorKey: 'user:42',
      generationRequestId: 'request-1',
      generationId: 'generation-1',
      payloadHash: 'payload-hash',
      producerToken: 'producer-token-1',
      now: '2026-08-25T03:00:00.000Z',
      leaseExpiresAt: '2026-08-25T03:01:00.000Z',
    });
    await store.markRunning({
      generationId: 'generation-1',
      producerToken: 'producer-token-1',
      now: '2026-08-25T03:00:00.000Z',
      leaseExpiresAt: '2026-08-25T03:01:00.000Z',
    });
    const terminalStore: ArenaGenerationTerminalStore = {
      readOwnedTerminal: vi.fn(async () => ({
        generationId: 'generation-1',
        generationRequestId: 'request-1',
        status: 'cancelled' as const,
        updatedAt: '2026-08-25T03:30:00.000Z',
        resultRef: null,
        markdown: '',
        reasoning: '',
        errorCode: 'USER_CANCELLED',
        payloadHash: 'payload-hash',
        contentAvailable: false,
      })),
      reconcileExpiredLease: vi.fn(async () => {
        throw new Error('existing durable cancellation must be adopted directly');
      }),
    };
    const service = createService(store, {
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    }, { terminalStore });

    const response = await service.status(new Request(
      'https://example.test/api/arena/generations/generation-1',
    ), { generationId: 'generation-1' });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      status: 'cancelled',
      resumable: false,
    });
    expect(store.states.get('generation-1')).toMatchObject({
      status: 'cancelled',
      terminal: { status: 'cancelled', code: 'USER_CANCELLED', replayUncertain: true },
      leaseExpiresAt: null,
      snapshot: null,
    });
    expect(store.events.get('generation-1')?.at(-1)).toEqual(expect.objectContaining({
      type: 'done',
      data: expect.objectContaining({
        status: 'cancelled',
        ok: false,
        code: 'USER_CANCELLED',
      }),
    }));
    expect(terminalStore.reconcileExpiredLease).not.toHaveBeenCalled();
  });

  test.each([
    ['request identity', { generationRequestId: 'request-other', payloadHash: 'payload-hash' }],
    ['payload identity', { generationRequestId: 'request-1', payloadHash: 'payload-other' }],
  ])('expired lease rejects a D1 terminal with mismatched %s', async (_label, identity) => {
    const store = new MemoryReplayStore();
    await store.reserve({
      actorKey: 'user:42',
      generationRequestId: 'request-1',
      generationId: 'generation-1',
      payloadHash: 'payload-hash',
      producerToken: 'producer-token-1',
      now: '2026-08-25T03:00:00.000Z',
      leaseExpiresAt: '2026-08-25T03:01:00.000Z',
    });
    await store.markRunning({
      generationId: 'generation-1',
      producerToken: 'producer-token-1',
      now: '2026-08-25T03:00:00.000Z',
      leaseExpiresAt: '2026-08-25T03:01:00.000Z',
    });
    const service = createService(store, {
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    }, {
      terminalStore: {
        readOwnedTerminal: vi.fn(async () => ({
          generationId: 'generation-1',
          ...identity,
          status: 'completed' as const,
          updatedAt: '2026-08-25T03:30:00.000Z',
          resultRef: 'r2:terminal',
          markdown: 'must not be adopted',
          reasoning: '',
          contentAvailable: true,
        })),
      },
    });

    const response = await service.status(new Request(
      'https://example.test/api/arena/generations/generation-1',
    ), { generationId: 'generation-1' });

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      code: 'GENERATION_TERMINAL_RECONCILIATION_PENDING',
    });
    expect(store.states.get('generation-1')?.terminal).toBeNull();
  });

  test('expired lease never promotes an unavailable durable preview to completed content', async () => {
    const store = new MemoryReplayStore();
    await store.reserve({
      actorKey: 'user:42',
      generationRequestId: 'request-1',
      generationId: 'generation-1',
      payloadHash: 'payload-hash',
      producerToken: 'producer-token-1',
      now: '2026-08-25T03:00:00.000Z',
      leaseExpiresAt: '2026-08-25T03:01:00.000Z',
    });
    await store.markRunning({
      generationId: 'generation-1',
      producerToken: 'producer-token-1',
      now: '2026-08-25T03:00:00.000Z',
      leaseExpiresAt: '2026-08-25T03:01:00.000Z',
    });
    const terminalStore: ArenaGenerationTerminalStore = {
      readOwnedTerminal: vi.fn(async () => ({
        generationId: 'generation-1',
        generationRequestId: 'request-1',
        status: 'completed' as const,
        updatedAt: '2026-08-25T03:30:00.000Z',
        resultRef: 'r2:terminal',
        markdown: 'truncated preview must never become final',
        reasoning: '',
        payloadHash: 'payload-hash',
        contentAvailable: false,
      })),
    };
    const service = createService(store, {
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    }, { terminalStore });
    const statusRequest = () => new Request(
      'https://example.test/api/arena/generations/generation-1',
    );

    const firstStatus = await service.status(statusRequest(), { generationId: 'generation-1' });
    const secondStatus = await service.status(statusRequest(), { generationId: 'generation-1' });
    const projection = await service.readOwnedProjection({
      actorKey: 'user:42',
      generationId: 'generation-1',
    });
    const resumed = await service.resume(new Request(
      'https://example.test/api/arena/generations/generation-1/stream',
    ), { generationId: 'generation-1' });

    for (const response of [firstStatus, secondStatus, resumed]) {
      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toMatchObject({
        code: 'GENERATION_TERMINAL_CONTENT_UNAVAILABLE',
      });
    }
    expect(projection).toEqual({
      kind: 'unavailable',
      code: 'GENERATION_TERMINAL_CONTENT_UNAVAILABLE',
    });
    expect(store.states.get('generation-1')).toMatchObject({
      status: 'completed',
      terminal: { status: 'completed', resultRef: 'r2:terminal' },
      snapshot: null,
      leaseExpiresAt: null,
    });
    expect(JSON.stringify(store.states.get('generation-1'))).not.toContain('truncated preview');
  });

  test('uses owned terminal storage when Redis state and replay have expired', async () => {
    const store = new MemoryReplayStore();
    const terminalStore: ArenaGenerationTerminalStore = {
      readOwnedTerminal: vi.fn(async () => ({
        generationId: 'generation-1',
        generationRequestId: 'request-1',
        status: 'completed' as const,
        updatedAt: '2026-08-25T04:00:00.000Z',
        resultRef: 'r2://report/1',
        markdown: '完整终态正文',
        reasoning: '',
        payloadHash: 'payload-hash',
        contentAvailable: true,
      })),
    };
    const execute = vi.fn(async () => ({ status: 'completed' as const }));
    const service = createService(store, { execute }, { terminalStore });

    const status = await service.status(new Request(
      'https://example.test/api/arena/generations/generation-1',
    ), { generationId: 'generation-1' });
    const resume = await service.resume(new Request(
      'https://example.test/api/arena/generations/generation-1/stream',
    ), { generationId: 'generation-1' });

    expect(status.status).toBe(200);
    expect(await status.json()).toMatchObject({
      status: 'completed',
      resultRef: 'r2://report/1',
    });
    expect(await resume.text()).toContain('event: snapshot');
    expect(await terminalStore.readOwnedTerminal).toHaveBeenCalledWith({
      actorKey: 'user:42',
      generationId: 'generation-1',
    });
    expect(execute).not.toHaveBeenCalled();
  });

  test('durable failed terminal fallback emits only its stable code and no Provider message', async () => {
    const store = new MemoryReplayStore();
    const terminalStore: ArenaGenerationTerminalStore = {
      readOwnedTerminal: vi.fn(async () => ({
        generationId: 'generation-1',
        generationRequestId: 'request-1',
        status: 'failed' as const,
        updatedAt: '2026-08-25T04:00:00.000Z',
        resultRef: null,
        markdown: '',
        reasoning: '',
        errorCode: 'AI_UPSTREAM_REQUEST_FAILED',
        payloadHash: 'payload-hash',
      })),
    };
    const service = createService(store, {
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    }, { terminalStore });

    const response = await service.resume(new Request(
      'https://example.test/api/arena/generations/generation-1/stream',
    ), { generationId: 'generation-1' });
    const replay = await response.text();

    expect(replay).toContain('event: error');
    expect(replay).toContain('"code":"AI_UPSTREAM_REQUEST_FAILED"');
    expect(replay).not.toMatch(/message|余额不足|provider/u);
  });

  test.each([false, true])('durable truncated terminal replays partial text and usage without redispatch, metadata cut=%s', async (metadataTruncated) => {
    const execute = vi.fn(async () => ({ status: 'completed' as const }));
    const terminalStore: ArenaGenerationTerminalStore = {
      readOwnedTerminal: vi.fn(async () => ({
        generationId: 'generation-1', generationRequestId: 'request-1',
        status: 'failed' as const, updatedAt: '2026-09-28T00:00:00Z',
        resultRef: 'r2:partial', markdown: 'partial body', reasoning: '',
        errorCode: 'AI_OUTPUT_TRUNCATED', metadataTruncated, payloadHash: 'hash', contentAvailable: true,
        telemetry: { usage: { completionTokens: 20, reasoningTokens: 15, textTokens: 5 } },
      })),
    };
    const service = createService(new MemoryReplayStore(), { execute }, { terminalStore });
    const response = await service.resume(new Request('https://example.test/api/arena/generations/generation-1/stream'),
      { generationId: 'generation-1' });
    const replay = await response.text();
    expect(replay).toContain('partial body');
    expect(replay).toContain('"textTokens":5');
    expect(replay).toContain('生成达到输出上限');
    expect(replay.includes('元数据未写完')).toBe(metadataTruncated);
    expect(replay).toContain('event: error');
    expect(replay).not.toContain('event: done');
    expect(execute).not.toHaveBeenCalled();
  });

  test('validates the resume cursor before generation lookup and advances terminal fallback ids', async () => {
    const store = new MemoryReplayStore();
    const terminalStore: ArenaGenerationTerminalStore = {
      readOwnedTerminal: vi.fn(async () => ({
        generationId: 'generation-1',
        generationRequestId: 'request-1',
        status: 'completed' as const,
        updatedAt: '2026-08-25T04:00:00.000Z',
        resultRef: 'r2://report/1',
        markdown: '完整终态正文',
        reasoning: '',
        payloadHash: 'payload-hash',
        contentAvailable: true,
      })),
    };
    const service = createService(store, {
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    }, { terminalStore });

    const malformed = await service.resume(new Request(
      'https://example.test/api/arena/generations/missing/stream?after=bad-cursor',
    ), { generationId: 'missing' });
    const resumed = await service.resume(new Request(
      'https://example.test/api/arena/generations/generation-1/stream?after=9-4',
    ), { generationId: 'generation-1' });
    const replay = await resumed.text();

    expect(malformed.status).toBe(400);
    expect(replay).toContain('id: 9-5\nevent: snapshot');
    expect(replay).toContain('id: 9-6\nevent: done');
  });

  test('emits one monotonic snapshot then an explicit error when the replay stream stays missing', async () => {
    const store = new MemoryReplayStore();
    await store.reserve({
      actorKey: 'user:42',
      generationRequestId: 'request-1',
      generationId: 'generation-1',
      payloadHash: 'payload-hash',
      producerToken: 'producer-token-1',
      now: '2026-08-25T04:00:00.000Z',
      leaseExpiresAt: '2026-08-25T04:10:00.000Z',
    });
    await store.markRunning({
      generationId: 'generation-1',
      producerToken: 'producer-token-1',
      now: '2026-08-25T04:00:00.000Z',
      leaseExpiresAt: '2026-08-25T04:10:00.000Z',
    });
    await store.writeSnapshot({
      generationId: 'generation-1',
      producerToken: 'producer-token-1',
      snapshot: {
        status: 'running',
        markdown: 'snapshot',
        reasoning: '',
        lastEventId: '1-0',
        updatedAt: '2026-08-25T04:00:00.000Z',
      },
      now: '2026-08-25T04:00:00.000Z',
    });
    vi.spyOn(store as GenerationReplayStore, 'readAfter').mockResolvedValue({
      kind: 'stream-missing',
      events: [],
    });
    const service = createService(store, {
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    });

    const resumed = await service.resume(new Request(
      'https://example.test/api/arena/generations/generation-1/stream?after=9-4',
    ), { generationId: 'generation-1' });
    const replay = await resumed.text();

    expect(replay.match(/event: snapshot/gu)).toHaveLength(1);
    expect(replay).toContain('id: 9-5\nevent: snapshot');
    expect(replay).toContain('id: 9-6\nevent: error');
    expect(replay).toContain('REPLAY_STREAM_MISSING');
  });

  test('waits for the first event when a new generation has state but no Redis stream yet', async () => {
    const store = new MemoryReplayStore();
    const readAfterFromMemory = store.readAfter.bind(store);
    const readAfter = vi.spyOn(store as GenerationReplayStore, 'readAfter').mockImplementation(async (input) => {
      if ((store.events.get(input.generationId) ?? []).length === 0) {
        return { kind: 'stream-missing', events: [] };
      }
      return readAfterFromMemory(input);
    });
    let emitFirstEvent!: () => void;
    const firstEventGate = new Promise<void>((resolve) => { emitFirstEvent = resolve; });
    const execute = vi.fn(async ({ emit }) => {
      await firstEventGate;
      await emit({ type: 'markdown', data: { chunk: 'first event' } });
      return { status: 'completed' as const };
    });
    const service = createService(store, { execute });

    const response = await service.create(createRequest('request-first-event'));
    await vi.waitFor(() => expect(readAfter).toHaveBeenCalled());
    emitFirstEvent();
    const replay = await response.text();

    expect(replay).toContain('first event');
    expect(replay).toContain('event: done');
    expect(replay).not.toContain('REPLAY_STREAM_MISSING');
  });

  test('reuses a deterministic D1 terminal after Redis TTL without starting Provider again', async () => {
    const store = new MemoryReplayStore();
    const terminalStore: ArenaGenerationTerminalStore = {
      readOwnedTerminal: vi.fn(async () => ({
        generationId: 'generation-1',
        generationRequestId: 'request-1',
        status: 'completed' as const,
        updatedAt: '2026-08-25T04:00:00.000Z',
        resultRef: 'r2:terminal',
        markdown: 'durable terminal body',
        reasoning: '',
        payloadHash: 'hash:{"value":"same"}',
        contentAvailable: true,
      })),
    };
    const execute = vi.fn(async () => ({ status: 'completed' as const }));
    const service = createService(store, { execute }, { terminalStore });

    const response = await service.create(createRequest('request-1'));

    expect(response.status).toBe(200);
    expect(response.headers.get('x-mahoshojo-generation-fallback')).toBe('terminal');
    expect(await response.text()).toContain('durable terminal body');
    expect(execute).not.toHaveBeenCalled();
    expect(store.states.get('generation-1')?.terminal?.status).toBe('completed');
    expect(store.states.get('generation-1')?.snapshot).toMatchObject({
      status: 'completed',
      markdown: 'durable terminal body',
      terminalResultRef: 'r2:terminal',
    });
    expect(store.events.get('generation-1')).toEqual([
      expect.objectContaining({
        type: 'done',
        data: expect.objectContaining({ ok: true, status: 'completed' }),
      }),
    ]);
  });

  test('D1 terminal reservation adoption fails closed when Redis evidence cannot commit', async () => {
    const store = new MemoryReplayStore();
    store.markTerminal = vi.fn(async () => {
      throw new Error('redis terminal unavailable');
    });
    const service = createService(store, {
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    }, {
      terminalStore: {
        readOwnedTerminal: vi.fn(async () => ({
          generationId: 'generation-1',
          generationRequestId: 'request-1',
          status: 'completed' as const,
          updatedAt: '2026-08-25T04:00:00.000Z',
          resultRef: 'r2:terminal',
          markdown: 'durable terminal body',
          reasoning: '',
          payloadHash: 'hash:{"value":"same"}',
          contentAvailable: true,
        })),
      },
    });

    const response = await service.create(createRequest('request-1'));

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      code: 'GENERATION_TERMINAL_RECONCILIATION_PENDING',
    });
  });

  test.each([
    ['request', { generationId: 'generation-1', generationRequestId: 'request-other' }],
    ['generation', { generationId: 'generation-other', generationRequestId: 'request-1' }],
  ])('D1 terminal reservation adoption rejects a mismatched %s identity', async (_label, identity) => {
    const store = new MemoryReplayStore();
    const execute = vi.fn(async () => ({ status: 'completed' as const }));
    const service = createService(store, { execute }, {
      terminalStore: {
        readOwnedTerminal: vi.fn(async () => ({
          ...identity,
          status: 'completed' as const,
          updatedAt: '2026-08-25T04:00:00.000Z',
          resultRef: 'r2:terminal',
          markdown: 'must not be adopted',
          reasoning: '',
          payloadHash: 'hash:{"value":"same"}',
          contentAvailable: true,
        })),
      },
    });

    const response = await service.create(createRequest('request-1'));

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      code: 'GENERATION_REQUEST_CONFLICT',
    });
    expect(execute).not.toHaveBeenCalled();
    expect(store.states.has('generation-1')).toBe(false);
  });

  test('rejects deterministic terminal identity reuse when the semantic payload hash differs', async () => {
    const store = new MemoryReplayStore();
    const terminalStore: ArenaGenerationTerminalStore = {
      readOwnedTerminal: vi.fn(async () => ({
        generationId: 'generation-1',
        generationRequestId: 'request-1',
        status: 'failed' as const,
        updatedAt: '2026-08-25T04:00:00.000Z',
        resultRef: null,
        markdown: '',
        reasoning: '',
        payloadHash: 'different-payload-hash',
      })),
    };
    const execute = vi.fn(async () => ({ status: 'completed' as const }));
    const service = createService(store, { execute }, { terminalStore });

    const response = await service.create(createRequest('request-1'));

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'GENERATION_REQUEST_CONFLICT' });
    expect(execute).not.toHaveBeenCalled();
    expect(store.states.has('generation-1')).toBe(false);
  });

  test('fails closed when durable completed output is temporarily unavailable', async () => {
    const store = new MemoryReplayStore();
    const terminalStore: ArenaGenerationTerminalStore = {
      readOwnedTerminal: vi.fn(async () => ({
        generationId: 'generation-1',
        generationRequestId: 'request-1',
        status: 'completed' as const,
        updatedAt: '2026-08-25T04:00:00.000Z',
        resultRef: 'r2://report/1',
        markdown: 'truncated preview',
        reasoning: '',
        payloadHash: 'payload-hash',
        contentAvailable: false,
      })),
    };
    const service = createService(store, {
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    }, { terminalStore });

    const resumed = await service.resume(new Request(
      'https://example.test/api/arena/generations/generation-1/stream',
    ), { generationId: 'generation-1' });

    expect(resumed.status).toBe(503);
    await expect(resumed.json()).resolves.toMatchObject({
      code: 'GENERATION_TERMINAL_CONTENT_UNAVAILABLE',
    });
  });

  test('reports an expired durable body as completed without a retryable storage failure', async () => {
    const store = new MemoryReplayStore();
    const terminalStore: ArenaGenerationTerminalStore = {
      readOwnedTerminal: vi.fn(async () => ({
        generationId: 'generation-1',
        generationRequestId: 'request-1',
        status: 'completed' as const,
        updatedAt: '2026-08-25T04:00:00.000Z',
        resultRef: 'r2://report/expired',
        markdown: '',
        reasoning: '',
        payloadHash: 'payload-hash',
        contentAvailable: false,
        contentUnavailableReason: 'not-found' as const,
      })),
    };
    const service = createService(store, {
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    }, { terminalStore });

    const status = await service.status(new Request(
      'https://example.test/api/arena/generations/generation-1',
    ), { generationId: 'generation-1' });
    const lookup = await service.lookup(new Request(
      'https://example.test/api/arena/generation-requests/request-1',
    ), { generationRequestId: 'request-1' });
    const projection = await service.readOwnedProjection({
      actorKey: 'user:42',
      generationId: 'generation-1',
    });
    const resumed = await service.resume(new Request(
      'https://example.test/api/arena/generations/generation-1/stream',
    ), { generationId: 'generation-1' });

    for (const response of [status, lookup]) {
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        status: 'completed',
        resumable: false,
        finalAuthoritative: true,
        resultAvailable: false,
        contentRetention: 'expired',
      });
    }
    expect(projection).toEqual({
      kind: 'found',
      projection: expect.objectContaining({
        status: 'completed',
        markdown: '',
        finalAuthoritative: true,
        resultAvailable: false,
        generationRecordId: null,
        contentRetention: 'expired',
      }),
    });
    expect(resumed.status).toBe(410);
    await expect(resumed.json()).resolves.toMatchObject({
      code: 'GENERATION_TERMINAL_CONTENT_EXPIRED',
    });
    await expect(service.resumeOwnedSubscription({
      actorKey: 'user:42',
      generationId: 'generation-1',
      after: null,
    })).resolves.toEqual({
      kind: 'unavailable',
      code: 'GENERATION_TERMINAL_CONTENT_EXPIRED',
    });
  });

  test('reports a completed unarchived output as completed with a narrow warning', async () => {
    const store = new MemoryReplayStore();
    const terminalStore: ArenaGenerationTerminalStore = {
      readOwnedTerminal: vi.fn(async () => ({
        generationId: 'generation-1',
        generationRequestId: 'request-1',
        status: 'completed' as const,
        updatedAt: '2026-08-25T04:00:00.000Z',
        resultRef: null,
        markdown: '',
        reasoning: '',
        payloadHash: 'payload-hash',
        persistenceWarning: 'OUTPUT_NOT_ARCHIVED' as const,
        contentAvailable: false,
        contentUnavailableReason: 'not-archived' as const,
      })),
    };
    const service = createService(store, {
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    }, { terminalStore });

    const status = await service.status(new Request(
      'https://example.test/api/arena/generations/generation-1',
    ), { generationId: 'generation-1' });
    const lookup = await service.lookup(new Request(
      'https://example.test/api/arena/generation-requests/request-1',
    ), { generationRequestId: 'request-1' });
    const projection = await service.readOwnedProjection({
      actorKey: 'user:42',
      generationId: 'generation-1',
    });
    const resumed = await service.resume(new Request(
      'https://example.test/api/arena/generations/generation-1/stream',
    ), { generationId: 'generation-1' });
    const resumedBody = await resumed.text();

    for (const response of [status, lookup]) {
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        status: 'completed',
        resumable: false,
        finalAuthoritative: true,
        resultAvailable: false,
        persistenceWarning: 'OUTPUT_NOT_ARCHIVED',
        replayUnavailable: true,
      });
    }
    expect(projection).toEqual({
      kind: 'found',
      projection: expect.objectContaining({
        status: 'completed',
        finalAuthoritative: true,
        resultAvailable: false,
        persistenceWarning: 'OUTPUT_NOT_ARCHIVED',
        replayUnavailable: true,
      }),
    });
    expect(resumed.status).toBe(200);
    expect(resumedBody).toContain('event: done');
    expect(resumedBody).toContain('"status":"completed"');
    expect(resumedBody).toContain('"persistenceWarning":"OUTPUT_NOT_ARCHIVED"');
    expect(resumedBody).toContain('"replayUnavailable":true');
    expect(resumedBody).not.toContain('event: error');
  });

  test('keeps an expired terminal completed when durable fallback wins an SSE replay race', async () => {
    const store = new MemoryReplayStore();
    await store.reserve({
      actorKey: 'user:42',
      generationRequestId: 'request-1',
      generationId: 'generation-1',
      payloadHash: 'payload-hash',
      producerToken: 'producer-token-1',
      now: '2026-08-25T04:00:00.000Z',
      leaseExpiresAt: '2026-08-25T05:00:00.000Z',
    });
    await store.markRunning({
      generationId: 'generation-1',
      producerToken: 'producer-token-1',
      now: '2026-08-25T04:00:00.000Z',
      leaseExpiresAt: '2026-08-25T05:00:00.000Z',
    });
    const originalReadState = store.readState.bind(store);
    vi.spyOn(store, 'readState')
      .mockImplementationOnce(originalReadState)
      .mockResolvedValue(null);
    const service = createService(store, {
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    }, {
      terminalStore: {
        readOwnedTerminal: vi.fn(async () => ({
          generationId: 'generation-1',
          generationRequestId: 'request-1',
          status: 'completed' as const,
          updatedAt: '2026-08-25T04:00:00.000Z',
          resultRef: 'r2://report/expired',
          markdown: '',
          reasoning: '',
          payloadHash: 'payload-hash',
          contentAvailable: false,
          contentUnavailableReason: 'not-found' as const,
        })),
      },
    });

    const resumed = await service.resume(new Request(
      'https://example.test/api/arena/generations/generation-1/stream',
    ), { generationId: 'generation-1' });
    const body = await resumed.text();

    expect(resumed.status).toBe(200);
    expect(body).toContain('event: snapshot');
    expect(body).toContain('event: done');
    expect(body).toContain('"status":"completed"');
    expect(body).toContain('"resultAvailable":false');
    expect(body).toContain('"contentRetention":"expired"');
    expect(body).not.toContain('"status":"failed"');
  });

  test('fails closed when the exact replay terminal entry was trimmed', async () => {
    const store = new MemoryReplayStore();
    const service = createService(store, {
      execute: vi.fn(async ({ emit }) => {
        await emit({ type: 'markdown', data: { chunk: '完整正文' } });
        return { status: 'completed' as const, resultRef: 'r2://report/1' };
      }),
    });
    const initial = await service.create(createRequest('request-1'));
    await initial.text();
    store.events.set('generation-1', []);

    const resumed = await service.resume(new Request(
      'https://example.test/api/arena/generations/generation-1/stream?after=9-4',
    ), { generationId: 'generation-1' });
    expect(resumed.status).toBe(503);
    await expect(resumed.json()).resolves.toMatchObject({
      code: 'GENERATION_TERMINAL_RECONCILIATION_PENDING',
    });
  });

  test('synthesizes terminal cursors beyond the JavaScript safe integer range', async () => {
    const store = new MemoryReplayStore();
    const service = createService(store, {
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    }, {
      terminalStore: {
        readOwnedTerminal: vi.fn(async () => ({
          generationId: 'generation-1',
          generationRequestId: 'request-1',
          status: 'completed' as const,
          updatedAt: '2026-08-25T04:00:00.000Z',
          resultRef: 'r2://report/large-cursor',
          markdown: '完整正文',
          reasoning: '',
          payloadHash: 'payload-hash',
          contentAvailable: true,
        })),
      },
    });

    const resumed = await service.resume(new Request(
      'https://example.test/api/arena/generations/generation-1/stream?after=9-999999999999999999999999999999',
    ), { generationId: 'generation-1' });
    const replay = await resumed.text();

    expect(replay).toContain('id: 9-1000000000000000000000000000000\nevent: snapshot');
    expect(replay).toContain('id: 9-1000000000000000000000000000001\nevent: done');
  });

  test('marks pre-reserve 5xx responses as not dispatched while omitting header on reserve failure', async () => {
    const store = new MemoryReplayStore();
    const service = createService(store, {
      prepare: vi.fn(async () => new Response(JSON.stringify({
        code: 'ARENA_SEASON_AUTHORITY_UNAVAILABLE',
        error: 'Arena season authority unavailable',
      }), { status: 503, headers: { 'Content-Type': 'application/json' } })),
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    });
    const preDispatchResponse = await service.create(createRequest('request-pre-dispatch-503'));
    expect(preDispatchResponse.status).toBe(503);
    expect(preDispatchResponse.headers.get('X-Mahoshojo-Generation-Dispatched')).toBe('false');

    const unavailableStore = new MemoryReplayStore();
    unavailableStore.reserveUnavailable = true;
    const reserveFailService = createService(unavailableStore, {
      execute: vi.fn(async () => ({ status: 'completed' as const })),
    });
    const reserveFailResponse = await reserveFailService.create(createRequest('request-reserve-fail-503'));
    expect(reserveFailResponse.status).toBe(503);
    expect(reserveFailResponse.headers.get('X-Mahoshojo-Generation-Dispatched')).toBeNull();
  });

  test('pre-cancel tombstone returns 202 before POST arrives and prevents late Provider execution', async () => {
    const { createMemoryGenerationReplayStore } = await import('../src/arena-generation/memory-replay-store');
    const store = createMemoryGenerationReplayStore();
    const execute = vi.fn(async () => ({ status: 'completed' as const }));
    const service = createArenaGenerationService({
      store,
      executor: { execute },
      resolveActor: async () => ({ actorKey: 'user:42' }),
      deriveGenerationId: async () => 'generation-tombstone-1',
      now: () => new Date('2026-08-25T04:00:00.000Z'),
      hashPayload: async (payload) => `hash:${JSON.stringify(payload)}`,
      replayPollMs: 1,
    });

    const firstCancel = await service.cancelRequest(new Request('https://example.test/api/arena/generate-stream', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ generationRequestId: 'request-tombstone-1', reason: 'user' }),
    }));
    expect(firstCancel.status).toBe(202);
    await expect(firstCancel.json()).resolves.toMatchObject({
      generationId: 'generation-tombstone-1',
      status: 'cancelling',
      cancelled: true,
    });

    const secondCancel = await service.cancelRequest(new Request('https://example.test/api/arena/generate-stream', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ generationRequestId: 'request-tombstone-1', reason: 'user' }),
    }));
    expect(secondCancel.status).toBe(200);
    await expect(secondCancel.json()).resolves.toMatchObject({
      generationId: 'generation-tombstone-1',
      status: 'cancelled',
      cancelled: true,
    });

    const lateCreate = await service.create(createRequest('request-tombstone-1'));
    expect(lateCreate.status).toBe(200);
    const body = await lateCreate.text();
    expect(body).toContain('"status":"cancelled"');
    expect(body).toContain('"code":"USER_CANCELLED"');
    expect(execute).not.toHaveBeenCalled();

    const lookup = await service.lookup(
      new Request('https://example.test/api/arena/generation-requests/request-tombstone-1'),
      { generationRequestId: 'request-tombstone-1' },
    );
    expect(lookup.status).toBe(200);
    await expect(lookup.json()).resolves.toMatchObject({
      generationId: 'generation-tombstone-1',
      status: 'cancelled',
      resumable: false,
    });
  });
});
