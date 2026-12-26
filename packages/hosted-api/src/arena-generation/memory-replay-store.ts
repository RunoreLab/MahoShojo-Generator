import { ROOM_GENERATION_START_GATE_VERSION, sameRoomGenerationAdmission, type RoomGenerationAdmission } from './room-start';
import {
  generationCancelCode,
  isArenaPreparationSeed,
  isArenaPreparationVersion,
  isGenerationCancelReason,
} from './service';
import type {
  GenerationReplayStore,
  GenerationReplayStoreState,
  GenerationStreamEvent,
} from './service';

const PRE_CANCELLED_PAYLOAD_HASH = '__PRE_CANCELLED__';

export type MemoryGenerationReplayStoreOptions = {
  maxEvents?: number;
  maxGenerations?: number;
  activeTtlMs?: number;
  terminalTtlMs?: number;
  now?: () => number;
  /** Synchronous authority check shares this test adapter's atomic turn. Missing authority denies. */
  verifyRoomAdmission?: (_admission: RoomGenerationAdmission, _producerTokenDigest: string | undefined, _now: number) => boolean;
};

const cloneState = (state: GenerationReplayStoreState): GenerationReplayStoreState => ({
  ...state,
  snapshot: state.snapshot ? { ...state.snapshot } : null,
  terminal: state.terminal ? {
    ...state.terminal,
    ...(state.terminal.publicError
      ? { publicError: { ...state.terminal.publicError } }
      : {}),
  } : null,
  intendedTerminal: state.intendedTerminal ? { ...state.intendedTerminal } : null,
});

/**
 * Process-local replay backend for deterministic unit/integration tests only.
 * Production and disaster-recovery adapters must use the shared Redis backend or fail closed.
 */
export const createMemoryGenerationReplayStore = (
  options: MemoryGenerationReplayStoreOptions = {},
): GenerationReplayStore => {
  const maxEvents = options.maxEvents ?? 1_000;
  const maxGenerations = options.maxGenerations ?? 100;
  const activeTtlMs = options.activeTtlMs ?? 60 * 60 * 1_000;
  const terminalTtlMs = options.terminalTtlMs ?? 45 * 60 * 1_000;
  const now = options.now ?? Date.now;
  if (!Number.isInteger(maxEvents) || maxEvents < 1) {
    throw new Error('maxEvents 必须是正整数');
  }
  if (!Number.isInteger(maxGenerations) || maxGenerations < 1) {
    throw new Error('maxGenerations 必须是正整数');
  }
  if (![activeTtlMs, terminalTtlMs].every((value) => Number.isFinite(value) && value > 0)) {
    throw new Error('memory replay TTL 必须是正有限数字');
  }
  const requests = new Map<string, {
    payloadHash: string;
    generationId: string;
    preparationSeed: string | null;
    preparationVersion: string | null;
  }>();
  const states = new Map<string, GenerationReplayStoreState>();
  const events = new Map<string, GenerationStreamEvent[]>();
  const sequences = new Map<string, number>();
  const expirations = new Map<string, number>();

  const deleteGeneration = (generationId: string): void => {
    states.delete(generationId);
    events.delete(generationId);
    sequences.delete(generationId);
    expirations.delete(generationId);
    for (const [key, value] of requests) {
      if (value.generationId === generationId) requests.delete(key);
    }
  };
  const prune = (): void => {
    const timestamp = now();
    for (const [generationId, expiresAt] of expirations) {
      if (expiresAt <= timestamp) deleteGeneration(generationId);
    }
    if (states.size <= maxGenerations) return;
    const oldest = Array.from(states.values()).sort((left, right) => (
      Date.parse(left.updatedAt) - Date.parse(right.updatedAt)
    ));
    for (const state of oldest.slice(0, states.size - maxGenerations)) {
      deleteGeneration(state.generationId);
    }
  };
  const writeState = (state: GenerationReplayStoreState): void => {
    states.set(state.generationId, state);
    expirations.set(
      state.generationId,
      now() + (state.terminal ? terminalTtlMs : activeTtlMs),
    );
    prune();
  };
  const ownsUnexpiredLease = (
    state: GenerationReplayStoreState,
    operationTime: string,
  ): boolean => state.leaseExpiresAt !== null
    && Number.isFinite(Date.parse(state.leaseExpiresAt))
    && Date.parse(state.leaseExpiresAt) > Date.parse(operationTime);

  const store: GenerationReplayStore = {
    async reserve(input) {
      const preparationSeed = input.preparationSeed ?? null;
      const preparationVersion = input.preparationVersion ?? null;
      if (
        (preparationSeed === null) !== (preparationVersion === null)
        || (preparationSeed !== null && !isArenaPreparationSeed(preparationSeed))
        || (preparationVersion !== null && !isArenaPreparationVersion(preparationVersion))
      ) {
        throw new Error('MEMORY_GENERATION_PREPARATION_INVALID');
      }
      prune();
      const requestKey = `${input.actorKey}\u0000${input.generationRequestId}`;
      const previous = requests.get(requestKey);
      if (previous) {
        if (previous.payloadHash === PRE_CANCELLED_PAYLOAD_HASH) {
          const existingState = states.get(previous.generationId);
          if (!existingState || existingState.identityCheckPending === true) return { kind: 'pre-cancel-pending' };
          if (existingState.status !== 'cancelled' || existingState.terminal?.status !== 'cancelled') return { kind: 'conflict' };
          previous.payloadHash = input.payloadHash;
          // Matching a late request must not extend the pre-cancel tombstone.
          states.set(previous.generationId, { ...existingState, payloadHash: input.payloadHash });
          return {
            kind: 'reused',
            generationId: previous.generationId,
            preparationSeed: previous.preparationSeed,
            preparationVersion: previous.preparationVersion,
          };
        }
        return previous.payloadHash === input.payloadHash
          ? {
            kind: 'reused',
            generationId: previous.generationId,
            preparationSeed: previous.preparationSeed,
            preparationVersion: previous.preparationVersion,
          }
          : { kind: 'conflict' };
      }
      // Match Redis: a different request must not overwrite a generation state.
      if (states.has(input.generationId)) return { kind: 'conflict' };
      requests.set(requestKey, {
        payloadHash: input.payloadHash,
        generationId: input.generationId,
        preparationSeed,
        preparationVersion,
      });
      writeState({
        actorKey: input.actorKey,
        generationId: input.generationId,
        generationRequestId: input.generationRequestId,
        payloadHash: input.payloadHash,
        ...(input.strictRandomMatch ? { strictRandomMatch: true } : {}),
        ...(input.identityCheckPending ? { identityCheckPending: true } : {}),
        mode: input.mode ?? null,
        ...(input.multiplayerParticipation ? { multiplayerParticipation: structuredClone(input.multiplayerParticipation) } : {}),
        producerToken: input.producerToken,
        ...(input.roomAdmission ? { roomAdmission: structuredClone(input.roomAdmission), producerTokenDigest: input.producerTokenDigest } : {}),
        status: 'reserved',
        lastEventId: null,
        updatedAt: input.now,
        leaseExpiresAt: input.leaseExpiresAt,
        snapshot: null,
        terminal: null,
        intendedTerminal: null,
        cancelRequested: false,
        cancelReason: null,
        preparationSeed,
        preparationVersion,
      });
      return {
        kind: 'created',
        generationId: input.generationId,
        preparationSeed,
        preparationVersion,
      };
    },

    async confirmIdentity(input) {
      prune();
      const state = states.get(input.generationId);
      if (
        !state
        || state.status !== 'reserved'
        || state.producerToken !== input.producerToken
        || state.identityCheckPending !== true
        || state.payloadHash === PRE_CANCELLED_PAYLOAD_HASH
        || state.terminal
        || !ownsUnexpiredLease(state, input.now)
      ) return { owned: false };
      // Like Redis KEEPTTL, confirming identity must not extend the reservation.
      const confirmed = { ...state };
      delete confirmed.identityCheckPending;
      states.set(input.generationId, confirmed);
      return { owned: true };
    },

    async confirmPreCancel(input) {
      prune();
      const state = states.get(input.generationId);
      if (
        !state
        || state.actorKey !== input.actorKey
        || state.status !== 'reserved'
        || state.producerToken !== input.producerToken
        || state.identityCheckPending !== true
        || state.payloadHash !== PRE_CANCELLED_PAYLOAD_HASH
        || state.terminal
        || !isGenerationCancelReason(state.cancelReason)
        || !ownsUnexpiredLease(state, input.now)
      ) return { owned: false };
      const reason = state.cancelReason;
      const cancelCode = generationCancelCode(reason);
      const sequence = (sequences.get(input.generationId) ?? 0) + 1;
      const terminalEvent: GenerationStreamEvent = {
        id: `${sequence}-0`, type: 'done', data: { ok: false, status: 'cancelled', code: cancelCode },
      };
      const cancelled = { ...state };
      delete cancelled.identityCheckPending;
      sequences.set(input.generationId, sequence);
      events.set(input.generationId, [...(events.get(input.generationId) ?? []), terminalEvent].slice(-maxEvents));
      writeState({
        ...cancelled,
        status: 'cancelled',
        lastEventId: terminalEvent.id,
        updatedAt: input.now,
        leaseExpiresAt: null,
        snapshot: null,
        terminal: { status: 'cancelled', code: cancelCode },
        intendedTerminal: null,
        cancelRequested: true,
        cancelReason: reason,
      });
      return { owned: true, cancelReason: reason };
    },

    async markRunning(input) {
      prune();
      const state = states.get(input.generationId);
      if (
        !state
        || state.producerToken !== input.producerToken
        || state.identityCheckPending === true
        || state.status !== 'reserved'
        || !ownsUnexpiredLease(state, input.now)
      ) {
        return { owned: false, cancelRequested: false };
      }
      if (state.roomAdmission || input.roomAdmission) {
        if (!input.roomAdmission || !sameRoomGenerationAdmission(state.roomAdmission, input.roomAdmission)
          || !options.verifyRoomAdmission?.(input.roomAdmission, state.producerTokenDigest, now())
          || (input.roomAdmission.version === ROOM_GENERATION_START_GATE_VERSION
            && (!(Date.parse(state.leaseExpiresAt!) > now()) || !(Date.parse(input.leaseExpiresAt) > now())))) {
          return { owned: false, cancelRequested: false };
        }
      }
      if (state.cancelRequested) {
        writeState({
          ...state,
          status: state.roomAdmission?.version === ROOM_GENERATION_START_GATE_VERSION ? 'reserved' : 'finalizing',
          updatedAt: input.now,
          leaseExpiresAt: input.leaseExpiresAt,
        });
        return {
          owned: true,
          cancelRequested: true,
          cancelReason: state.cancelReason ?? 'user',
        };
      }
      writeState({
        ...state,
        status: 'running',
        updatedAt: input.now,
        leaseExpiresAt: input.leaseExpiresAt,
      });
      return { owned: true, cancelRequested: false };
    },

    async claimFinalization(input) {
      prune();
      const state = states.get(input.generationId);
      if (
        !state
        || state.producerToken !== input.producerToken
        || state.identityCheckPending === true
        || !ownsUnexpiredLease(state, input.now)
      ) return { kind: 'fenced' };
      if (state.cancelRequested) {
        const cancelReason = state.cancelReason ?? 'user';
        writeState({
          ...state,
          status: 'finalizing',
          updatedAt: input.now,
          leaseExpiresAt: input.leaseExpiresAt,
          intendedTerminal: {
            status: 'cancelled',
            code: generationCancelCode(cancelReason),
          },
        });
        return { kind: 'cancelled', cancelReason };
      }
      if (state.status !== 'running' && state.status !== 'finalizing') return { kind: 'fenced' };
      writeState({
        ...state,
        status: 'finalizing',
        updatedAt: input.now,
        leaseExpiresAt: input.leaseExpiresAt,
        intendedTerminal: input.terminal ?? state.intendedTerminal ?? null,
      });
      return { kind: 'claimed' };
    },

    async claimLeaseExpiry(input) {
      prune();
      const state = states.get(input.generationId);
      if (!state) return { kind: 'not-found' };
      if (state.actorKey !== input.actorKey) return { kind: 'forbidden' };
      if (state.identityCheckPending === true) return { kind: 'not-expired' };
      if (state.terminal) return { kind: 'terminal', status: state.terminal.status };
      if (!state.leaseExpiresAt || Date.parse(state.leaseExpiresAt) > Date.parse(input.now)) {
        return { kind: 'not-expired' };
      }
      if (state.status !== 'reserved' && state.status !== 'running' && state.status !== 'finalizing') {
        return { kind: 'not-expired' };
      }
      writeState({
        ...state,
        producerToken: input.reaperToken,
        status: 'finalizing',
        updatedAt: input.now,
        leaseExpiresAt: input.leaseExpiresAt,
      });
      return {
        kind: 'claimed',
        generationRequestId: state.generationRequestId,
        payloadHash: state.payloadHash,
        mode: state.mode ?? null,
        intendedTerminal: state.intendedTerminal ?? null,
      };
    },

    async releaseReservation(input) {
      prune();
      const state = states.get(input.generationId);
      if (
        !state
        || state.producerToken !== input.producerToken
        || state.status !== 'reserved'
      ) return { released: false };
      deleteGeneration(input.generationId);
      return { released: true };
    },

    async heartbeat(input) {
      prune();
      const state = states.get(input.generationId);
      if (
        !state
        || state.producerToken !== input.producerToken
        || state.identityCheckPending === true
        || (state.status !== 'running' && state.status !== 'finalizing')
        || !ownsUnexpiredLease(state, input.now)
      ) {
        return { owned: false, cancelRequested: false };
      }
      writeState({
        ...state,
        updatedAt: input.now,
        leaseExpiresAt: input.leaseExpiresAt,
      });
      return state.cancelRequested
        ? {
          owned: true,
          cancelRequested: true,
          cancelReason: state.cancelReason ?? 'user',
        }
        : { owned: true, cancelRequested: false };
    },

    async appendEvents(input) {
      prune();
      const state = states.get(input.generationId);
      if (
        !state
        || state.producerToken !== input.producerToken
        || state.identityCheckPending === true
        || (state.status !== 'running' && state.status !== 'finalizing')
        || !ownsUnexpiredLease(state, input.now)
      ) {
        return { owned: false, events: [] };
      }
      let sequence = sequences.get(input.generationId) ?? 0;
      const appended = input.events.map((event): GenerationStreamEvent => {
        sequence += 1;
        return { ...event, id: `${sequence}-0` };
      });
      sequences.set(input.generationId, sequence);
      const retained = [...(events.get(input.generationId) ?? []), ...appended].slice(-maxEvents);
      events.set(input.generationId, retained);
      writeState({
        ...state,
        lastEventId: appended.at(-1)?.id ?? state.lastEventId,
        updatedAt: input.now,
      });
      return { owned: true, events: appended };
    },

    async writeSnapshot(input) {
      prune();
      const state = states.get(input.generationId);
      const statusMatchesLifecycle = state?.status === 'running' || state?.status === 'finalizing'
        ? input.snapshot.status === 'running'
        : Boolean(state?.terminal) && input.snapshot.status === state?.status;
      if (
        !state
        || state.producerToken !== input.producerToken
        || state.identityCheckPending === true
        || !statusMatchesLifecycle
        || (!state.terminal && !ownsUnexpiredLease(state, input.now))
      ) return { owned: false };
      writeState({
        ...state,
        snapshot: { ...input.snapshot },
        updatedAt: input.now,
      });
      return { owned: true };
    },

    async readSnapshot(input) {
      prune();
      const snapshot = states.get(input.generationId)?.snapshot;
      return snapshot ? { ...snapshot } : null;
    },

    async readEvent(input) {
      prune();
      const event = (events.get(input.generationId) ?? [])
        .find((candidate) => candidate.id === input.eventId);
      return event ? { ...event } : null;
    },

    async readAfter(input) {
      prune();
      const retained = events.get(input.generationId) ?? [];
      if (!input.after) return { kind: 'events', events: retained.map((event) => ({ ...event })) };
      const index = retained.findIndex((event) => event.id === input.after);
      if (index >= 0) {
        return {
          kind: 'events',
          events: retained.slice(index + 1).map((event) => ({ ...event })),
        };
      }
      const numericCursor = Number(input.after.split('-', 1)[0]);
      const latestSequence = sequences.get(input.generationId) ?? 0;
      if (
        Number.isInteger(numericCursor)
        && numericCursor >= latestSequence
      ) return { kind: 'events', events: [] };
      return {
        kind: 'window-lost',
        events: retained.map((event) => ({ ...event })),
      };
    },

    async markTerminal(input) {
      prune();
      if (
        !input.terminalEvent
        || Boolean(input.terminalSnapshot) === (input.clearTerminalSnapshot === true)
        || (input.terminalSnapshot && input.terminalSnapshot.status !== input.terminal.status)
      ) {
        throw new Error('MEMORY_GENERATION_TERMINAL_EVIDENCE_INVALID');
      }
      const state = states.get(input.generationId);
      if (
        !state
        || state.producerToken !== input.producerToken
        || state.identityCheckPending === true
        || (!state.terminal && !ownsUnexpiredLease(state, input.now))
      ) {
        return { owned: false, applied: false };
      }
      if (state.terminal) return { owned: true, applied: false };
      let sequence = sequences.get(input.generationId) ?? 0;
      sequence += 1;
      const terminalEvent: GenerationStreamEvent = {
        ...input.terminalEvent,
        id: `${sequence}-0`,
      };
      sequences.set(input.generationId, sequence);
      events.set(input.generationId, [
        ...(events.get(input.generationId) ?? []),
        terminalEvent,
      ].slice(-maxEvents));
      writeState({
        ...state,
        status: input.terminal.status,
        terminal: {
          ...input.terminal,
          ...(input.terminal.publicError
            ? { publicError: { ...input.terminal.publicError } }
            : {}),
        },
        intendedTerminal: null,
        lastEventId: terminalEvent.id,
        snapshot: input.terminalSnapshot ? {
          ...input.terminalSnapshot,
          lastEventId: terminalEvent.id,
        } : null,
        leaseExpiresAt: null,
        updatedAt: input.now,
      });
      return {
        owned: true,
        applied: true,
        event: terminalEvent,
      };
    },

    async readState(input) {
      prune();
      const state = states.get(input.generationId);
      if (!state || (input.actorKey && state.actorKey !== input.actorKey)) return null;
      return cloneState(state);
    },

    async requestCancel(input) {
      prune();
      const state = states.get(input.generationId);
      if (!state) {
        if (input.preCancelRequestId && !input.roomAdmission) {
          const requestKey = `${input.actorKey}\u0000${input.preCancelRequestId}`;
          const existingRequest = requests.get(requestKey);
          // A surviving identity without its state is not evidence that a new
          // pre-cancel can safely replace it.
          if (existingRequest) return { kind: 'not-found' };
          if (input.preCancelCheck) {
            requests.set(requestKey, {
              payloadHash: PRE_CANCELLED_PAYLOAD_HASH,
              generationId: input.generationId,
              preparationSeed: null,
              preparationVersion: null,
            });
            writeState({
              actorKey: input.actorKey,
              generationId: input.generationId,
              generationRequestId: input.preCancelRequestId,
              payloadHash: PRE_CANCELLED_PAYLOAD_HASH,
              mode: null,
              producerToken: input.preCancelCheck.producerToken,
              identityCheckPending: true,
              status: 'reserved',
              lastEventId: null,
              updatedAt: input.now,
              leaseExpiresAt: input.preCancelCheck.leaseExpiresAt,
              snapshot: null,
              terminal: null,
              intendedTerminal: null,
              cancelRequested: false,
              cancelReason: input.reason,
              preparationSeed: null,
              preparationVersion: null,
            });
            return { kind: 'pre-cancel-pending' };
          }
          const cancelCode = generationCancelCode(input.reason);
          const terminalEvent: GenerationStreamEvent = {
            id: '1-0',
            type: 'done',
            data: { ok: false, status: 'cancelled', code: cancelCode },
          };
          sequences.set(input.generationId, 1);
          events.set(input.generationId, [terminalEvent]);
          requests.set(requestKey, {
            payloadHash: PRE_CANCELLED_PAYLOAD_HASH,
            generationId: input.generationId,
            preparationSeed: null,
            preparationVersion: null,
          });
          writeState({
            actorKey: input.actorKey,
            generationId: input.generationId,
            generationRequestId: input.preCancelRequestId,
            payloadHash: PRE_CANCELLED_PAYLOAD_HASH,
            mode: null,
            producerToken: `pre-cancel:${input.generationId}`,
            status: 'cancelled',
            lastEventId: terminalEvent.id,
            updatedAt: input.now,
            leaseExpiresAt: null,
            snapshot: null,
            terminal: { status: 'cancelled', code: cancelCode },
            intendedTerminal: null,
            cancelRequested: true,
            cancelReason: input.reason,
            preparationSeed: null,
            preparationVersion: null,
          });
          return { kind: 'accepted', cancelReason: input.reason };
        }
        return { kind: 'not-found' };
      }
      if (state.actorKey !== input.actorKey) return { kind: 'forbidden' };
      if (input.roomAdmission && (!sameRoomGenerationAdmission(state.roomAdmission, input.roomAdmission)
        || (input.producerTokenDigest !== null && state.producerTokenDigest !== input.producerTokenDigest))) return { kind: 'forbidden' };
      if (state.terminal) return { kind: 'terminal', status: state.terminal.status };
      if (state.status === 'finalizing') return { kind: 'finalizing' };
      if (state.strictRandomMatch === true || state.identityCheckPending === true) return { kind: 'strict-active' };
      const cancelReason = state.cancelRequested
        ? state.cancelReason ?? 'user'
        : input.reason;
      writeState({
        ...state,
        cancelRequested: true,
        cancelReason,
        updatedAt: input.now,
      });
      return { kind: 'accepted', cancelReason, ...(input.roomAdmission ? { previousStatus: state.status as 'reserved' | 'running' } : {}) };
    },
  };
  return Object.freeze(store);
};
