import { describe, expect, it } from 'vitest';

import { createMemoryGenerationReplayStore } from '../src/arena-generation/memory-replay-store';

const producerToken = 'producer-token-1';
const preparationSeed = '11'.repeat(32);

const reserve = (store: ReturnType<typeof createMemoryGenerationReplayStore>, strictRandomMatch = false, identityCheckPending = false) => store.reserve({
  actorKey: 'user:1',
  generationRequestId: 'request-1',
  generationId: 'generation-1',
  payloadHash: 'hash-1',
  ...(strictRandomMatch ? { strictRandomMatch: true } : {}),
  ...(identityCheckPending ? { identityCheckPending: true } : {}),
  preparationSeed,
  preparationVersion: 'arena-runtime-v1',
  producerToken,
  now: '2026-08-25T00:00:00.000Z',
  leaseExpiresAt: '2026-08-25T00:01:00.000Z',
});

describe('memory generation replay store', () => {
  it('fences generation, reaping and cancellation while identity verification is pending', async () => {
    const store = createMemoryGenerationReplayStore();
    await reserve(store, false, true);
    const before = await store.readState({ generationId: 'generation-1', actorKey: 'user:1' });
    expect(before).toMatchObject({ status: 'reserved', identityCheckPending: true, cancelRequested: false });

    await expect(store.markRunning({
      generationId: 'generation-1', producerToken,
      now: '2026-08-25T00:00:01.000Z', leaseExpiresAt: '2026-08-25T00:01:01.000Z',
    })).resolves.toEqual({ owned: false, cancelRequested: false });
    await expect(store.claimFinalization({
      generationId: 'generation-1', producerToken,
      now: '2026-08-25T00:00:01.000Z', leaseExpiresAt: '2026-08-25T00:01:01.000Z',
    })).resolves.toEqual({ kind: 'fenced' });
    await expect(store.markTerminal({
      generationId: 'generation-1', producerToken,
      terminal: { status: 'failed' }, terminalEvent: { type: 'error', data: { ok: false, status: 'failed' } },
      clearTerminalSnapshot: true, now: '2026-08-25T00:00:01.000Z',
    })).resolves.toEqual({ owned: false, applied: false });
    await expect(store.claimLeaseExpiry({
      generationId: 'generation-1', actorKey: 'user:1', reaperToken: 'reaper',
      now: '2026-08-25T00:02:00.000Z', leaseExpiresAt: '2026-08-25T00:03:00.000Z',
    })).resolves.toEqual({ kind: 'not-expired' });
    await expect(store.claimLeaseExpiry({
      generationId: 'generation-1', actorKey: 'user:2', reaperToken: 'reaper',
      now: '2026-08-25T00:02:00.000Z', leaseExpiresAt: '2026-08-25T00:03:00.000Z',
    })).resolves.toEqual({ kind: 'forbidden' });
    await expect(store.requestCancel({
      generationId: 'generation-1', actorKey: 'user:1', reason: 'user', now: '2026-08-25T00:00:01.000Z',
    })).resolves.toEqual({ kind: 'strict-active' });
    await expect(store.confirmIdentity!({
      generationId: 'generation-1', producerToken: 'stale-token', now: '2026-08-25T00:00:01.000Z',
    })).resolves.toEqual({ owned: false });
    await expect(store.confirmIdentity!({
      generationId: 'generation-1', producerToken, now: '2026-08-25T00:01:00.000Z',
    })).resolves.toEqual({ owned: false });
    expect(await store.readState({ generationId: 'generation-1', actorKey: 'user:1' })).toEqual(before);
  });

  it('allows only the current unexpired reserved producer to confirm identity', async () => {
    const store = createMemoryGenerationReplayStore();
    await reserve(store, false, true);
    await expect(store.confirmIdentity!({
      generationId: 'generation-1', producerToken, now: '2026-08-25T00:00:01.000Z',
    })).resolves.toEqual({ owned: true });
    const confirmed = await store.readState({ generationId: 'generation-1', actorKey: 'user:1' });
    expect(confirmed).not.toHaveProperty('identityCheckPending');
    expect(confirmed).toMatchObject({ status: 'reserved', updatedAt: '2026-08-25T00:00:00.000Z',
      leaseExpiresAt: '2026-08-25T00:01:00.000Z' });
    await expect(store.confirmIdentity!({
      generationId: 'generation-1', producerToken, now: '2026-08-25T00:00:02.000Z',
    })).resolves.toEqual({ owned: false });
    await expect(store.markRunning({
      generationId: 'generation-1', producerToken,
      now: '2026-08-25T00:00:02.000Z', leaseExpiresAt: '2026-08-25T00:01:02.000Z',
    })).resolves.toEqual({ owned: true, cancelRequested: false });
    await expect(store.requestCancel({
      generationId: 'generation-1', actorKey: 'user:1', reason: 'user', now: '2026-08-25T00:00:03.000Z',
    })).resolves.toEqual({ kind: 'accepted', cancelReason: 'user' });
    await expect(store.confirmIdentity!({
      generationId: 'generation-1', producerToken, now: '2026-08-25T00:00:04.000Z',
    })).resolves.toEqual({ owned: false });
  });

  it('does not extend the storage TTL while confirming identity', async () => {
    let timestamp = 0;
    const store = createMemoryGenerationReplayStore({ activeTtlMs: 100, now: () => timestamp });
    await reserve(store, false, true);
    timestamp = 90;
    await expect(store.confirmIdentity!({
      generationId: 'generation-1', producerToken, now: '2026-08-25T00:00:01.000Z',
    })).resolves.toEqual({ owned: true });
    timestamp = 101;
    await expect(store.readState({ generationId: 'generation-1' })).resolves.toBeNull();
  });

  it('allows lease recovery after an identity-confirmed producer expires', async () => {
    const store = createMemoryGenerationReplayStore();
    await reserve(store, false, true);
    await expect(store.confirmIdentity!({
      generationId: 'generation-1', producerToken, now: '2026-08-25T00:00:01.000Z',
    })).resolves.toEqual({ owned: true });
    await expect(store.claimLeaseExpiry({
      generationId: 'generation-1', actorKey: 'user:1', reaperToken: 'reaper',
      now: '2026-08-25T00:02:00.000Z', leaseExpiresAt: '2026-08-25T00:03:00.000Z',
    })).resolves.toMatchObject({ kind: 'claimed', generationRequestId: 'request-1', payloadHash: 'hash-1' });
    await expect(store.markRunning({
      generationId: 'generation-1', producerToken,
      now: '2026-08-25T00:02:01.000Z', leaseExpiresAt: '2026-08-25T00:03:01.000Z',
    })).resolves.toEqual({ owned: false, cancelRequested: false });
  });

  it('keeps older reservations without the identity marker usable', async () => {
    const store = createMemoryGenerationReplayStore();
    await reserve(store);
    expect(await store.readState({ generationId: 'generation-1' })).not.toHaveProperty('identityCheckPending');
    await expect(store.confirmIdentity!({
      generationId: 'generation-1', producerToken, now: '2026-08-25T00:00:01.000Z',
    })).resolves.toEqual({ owned: false });
    await expect(store.markRunning({
      generationId: 'generation-1', producerToken,
      now: '2026-08-25T00:00:02.000Z', leaseExpiresAt: '2026-08-25T00:01:02.000Z',
    })).resolves.toEqual({ owned: true, cancelRequested: false });
  });

  it('allows only the reservation owner to release a pending reservation', async () => {
    const store = createMemoryGenerationReplayStore();
    await reserve(store, false, true);
    await expect(store.releaseReservation({ generationId: 'generation-1', producerToken: 'stale-token' }))
      .resolves.toEqual({ released: false });
    await expect(store.releaseReservation({ generationId: 'generation-1', producerToken }))
      .resolves.toEqual({ released: true });
    await expect(store.confirmIdentity!({
      generationId: 'generation-1', producerToken, now: '2026-08-25T00:00:01.000Z',
    })).resolves.toEqual({ owned: false });
  });

  it.each(['reserved', 'running'] as const)('retains a strict marker and refuses cancellation while %s', async (status) => {
    const store = createMemoryGenerationReplayStore();
    await reserve(store, true);
    if (status === 'running') {
      await expect(store.markRunning({
        generationId: 'generation-1', producerToken,
        now: '2026-08-25T00:00:00.000Z', leaseExpiresAt: '2026-08-25T00:01:00.000Z',
      })).resolves.toMatchObject({ owned: true });
    }
    const before = await store.readState({ generationId: 'generation-1', actorKey: 'user:1' });
    expect(before).toMatchObject({ strictRandomMatch: true, status, cancelRequested: false });

    await expect(store.requestCancel({
      generationId: 'generation-1', actorKey: 'user:2', reason: 'user', now: '2026-08-25T00:00:01.000Z',
    })).resolves.toEqual({ kind: 'forbidden' });
    for (const reason of ['user', 'content_policy'] as const) {
      await expect(store.requestCancel({
        generationId: 'generation-1', actorKey: 'user:1', reason, now: '2026-08-25T00:00:01.000Z',
      })).resolves.toEqual({ kind: 'strict-active' });
    }
    expect(await store.readState({ generationId: 'generation-1', actorKey: 'user:1' })).toEqual(before);
  });

  it('returns an existing strict terminal before the cancellation guard', async () => {
    const store = createMemoryGenerationReplayStore();
    await reserve(store, true);
    await store.markTerminal({
      generationId: 'generation-1', producerToken,
      terminal: { status: 'completed' },
      terminalEvent: { type: 'done', data: { ok: true, status: 'completed' } },
      clearTerminalSnapshot: true, now: '2026-08-25T00:00:01.000Z',
    });
    await expect(store.requestCancel({
      generationId: 'generation-1', actorKey: 'user:1', reason: 'user', now: '2026-08-25T00:00:02.000Z',
    })).resolves.toEqual({ kind: 'terminal', status: 'completed' });
  });

  it.each(['user', 'content_policy'] as const)('confirms a two-stage pre-cancel with reason %s before reusing its tombstone', async (reason) => {
    const store = createMemoryGenerationReplayStore();
    const cancelToken = 'pre-cancel-token';
    const cancel = {
      generationId: 'generation-1', actorKey: 'user:1', reason,
      now: '2026-08-25T00:00:00.000Z', preCancelRequestId: 'request-1',
      preCancelCheck: { producerToken: cancelToken, leaseExpiresAt: '2026-08-25T00:01:00.000Z' },
    };
    await expect(store.requestCancel(cancel)).resolves.toEqual({ kind: 'pre-cancel-pending' });
    const pending = await store.readState({ generationId: 'generation-1', actorKey: 'user:1' });
    expect(pending).toMatchObject({ status: 'reserved', identityCheckPending: true, payloadHash: '__PRE_CANCELLED__',
      producerToken: cancelToken, lastEventId: null, terminal: null, cancelRequested: false, cancelReason: reason });
    await expect(store.readEvent({ generationId: 'generation-1', eventId: '1-0' })).resolves.toBeNull();

    // A concurrent POST cannot consume the tombstone or start a producer while
    // the original cancellation is still proving its identity.
    await expect(reserve(store)).resolves.toEqual({ kind: 'pre-cancel-pending' });
    expect(await store.readState({ generationId: 'generation-1', actorKey: 'user:1' })).toEqual(pending);
    await expect(store.confirmIdentity!({
      generationId: 'generation-1', producerToken: cancelToken, now: '2026-08-25T00:00:01.000Z',
    })).resolves.toEqual({ owned: false });
    await expect(store.confirmPreCancel!({
      generationId: 'generation-1', actorKey: 'user:1', producerToken: cancelToken, now: '2026-08-25T00:00:01.000Z',
    })).resolves.toEqual({ owned: true, cancelReason: reason });
    const terminal = await store.readState({ generationId: 'generation-1', actorKey: 'user:1' });
    const code = reason === 'content_policy' ? 'CONTENT_POLICY_CANCELLED' : 'USER_CANCELLED';
    expect(terminal).not.toHaveProperty('identityCheckPending');
    expect(terminal).toMatchObject({ status: 'cancelled', lastEventId: '1-0', leaseExpiresAt: null,
      terminal: { status: 'cancelled', code }, cancelRequested: true, cancelReason: reason });
    expect(await store.readEvent({ generationId: 'generation-1', eventId: '1-0' })).toEqual({
      id: '1-0', type: 'done', data: { ok: false, status: 'cancelled', code },
    });
    await expect(reserve(store)).resolves.toEqual({ kind: 'reused', generationId: 'generation-1',
      preparationSeed: null, preparationVersion: null });
    await expect(store.requestCancel(cancel)).resolves.toEqual({ kind: 'terminal', status: 'cancelled' });
  });

  it('keeps a pre-cancel pending on a wrong owner, token or expired lease', async () => {
    const store = createMemoryGenerationReplayStore();
    const cancel = {
      generationId: 'generation-1', actorKey: 'user:1', reason: 'user' as const,
      now: '2026-08-25T00:00:00.000Z', preCancelRequestId: 'request-1',
      preCancelCheck: { producerToken: 'pre-cancel-token', leaseExpiresAt: '2026-08-25T00:01:00.000Z' },
    };
    await store.requestCancel(cancel);
    const pending = await store.readState({ generationId: 'generation-1', actorKey: 'user:1' });
    for (const attempt of [
      { actorKey: 'user:2', producerToken: 'pre-cancel-token', now: '2026-08-25T00:00:01.000Z' },
      { actorKey: 'user:1', producerToken: 'wrong-token', now: '2026-08-25T00:00:01.000Z' },
      { actorKey: 'user:1', producerToken: 'pre-cancel-token', now: '2026-08-25T00:01:00.000Z' },
    ]) {
      await expect(store.confirmPreCancel!({ generationId: 'generation-1', ...attempt })).resolves.toEqual({ owned: false });
    }
    await expect(store.requestCancel(cancel)).resolves.toEqual({ kind: 'strict-active' });
    await expect(store.markRunning({
      generationId: 'generation-1', producerToken: 'pre-cancel-token',
      now: '2026-08-25T00:00:01.000Z', leaseExpiresAt: '2026-08-25T00:01:01.000Z',
    })).resolves.toEqual({ owned: false, cancelRequested: false });
    expect(await store.readState({ generationId: 'generation-1', actorKey: 'user:1' })).toEqual(pending);
    await expect(store.readEvent({ generationId: 'generation-1', eventId: '1-0' })).resolves.toBeNull();
  });

  it('does not let pre-cancel confirmation clear an ordinary pending identity check', async () => {
    const store = createMemoryGenerationReplayStore();
    await reserve(store, false, true);
    const before = await store.readState({ generationId: 'generation-1', actorKey: 'user:1' });
    await expect(store.confirmPreCancel!({
      generationId: 'generation-1', actorKey: 'user:1', producerToken, now: '2026-08-25T00:00:01.000Z',
    })).resolves.toEqual({ owned: false });
    expect(await store.readState({ generationId: 'generation-1', actorKey: 'user:1' })).toEqual(before);
  });

  it('does not replace a pending pre-cancel with a different request for the same generation', async () => {
    const store = createMemoryGenerationReplayStore();
    await store.requestCancel({
      generationId: 'generation-1', actorKey: 'user:1', reason: 'user', now: '2026-08-25T00:00:00.000Z',
      preCancelRequestId: 'request-1', preCancelCheck: { producerToken: 'pre-cancel-token', leaseExpiresAt: '2026-08-25T00:01:00.000Z' },
    });
    const before = await store.readState({ generationId: 'generation-1', actorKey: 'user:1' });
    await expect(store.reserve({
      generationId: 'generation-1', actorKey: 'user:2', generationRequestId: 'request-2', payloadHash: 'hash-2',
      producerToken, now: '2026-08-25T00:00:01.000Z', leaseExpiresAt: '2026-08-25T00:01:01.000Z',
    })).resolves.toEqual({ kind: 'conflict' });
    expect(await store.readState({ generationId: 'generation-1', actorKey: 'user:1' })).toEqual(before);
  });

  it('keeps concurrent pre-cancel and create ordered by the first reservation', async () => {
    const cancelFirst = createMemoryGenerationReplayStore();
    const cancel = {
      generationId: 'generation-1', actorKey: 'user:1', reason: 'user' as const, now: '2026-08-25T00:00:00.000Z',
      preCancelRequestId: 'request-1', preCancelCheck: { producerToken: 'pre-cancel-token', leaseExpiresAt: '2026-08-25T00:01:00.000Z' },
    };
    await expect(Promise.all([cancelFirst.requestCancel(cancel), reserve(cancelFirst, false, true)]))
      .resolves.toEqual([{ kind: 'pre-cancel-pending' }, { kind: 'pre-cancel-pending' }]);
    expect(await cancelFirst.readState({ generationId: 'generation-1' }))
      .toMatchObject({ identityCheckPending: true, producerToken: 'pre-cancel-token', payloadHash: '__PRE_CANCELLED__' });

    const createFirst = createMemoryGenerationReplayStore();
    const [created, cancelBlocked] = await Promise.all([reserve(createFirst, false, true), createFirst.requestCancel(cancel)]);
    expect(created.kind).toBe('created');
    expect(cancelBlocked).toEqual({ kind: 'strict-active' });
    expect(await createFirst.readState({ generationId: 'generation-1' }))
      .toMatchObject({ identityCheckPending: true, producerToken, payloadHash: 'hash-1', terminal: null });
  });

  it('preserves a genuine finalizing result for an active strict request', async () => {
    const store = createMemoryGenerationReplayStore();
    await reserve(store, true);
    await store.markRunning({
      generationId: 'generation-1', producerToken, now: '2026-08-25T00:00:00.000Z', leaseExpiresAt: '2026-08-25T00:01:00.000Z',
    });
    await store.claimFinalization({
      generationId: 'generation-1', producerToken, now: '2026-08-25T00:00:01.000Z', leaseExpiresAt: '2026-08-25T00:01:01.000Z',
    });
    await expect(store.requestCancel({
      generationId: 'generation-1', actorKey: 'user:1', reason: 'user', now: '2026-08-25T00:00:02.000Z',
    })).resolves.toEqual({ kind: 'finalizing' });
  });

  it('keeps reservation idempotent and owner-scoped', async () => {
    const store = createMemoryGenerationReplayStore();
    await expect(reserve(store)).resolves.toMatchObject({ kind: 'created' });
    await expect(reserve(store)).resolves.toEqual({
      kind: 'reused',
      generationId: 'generation-1',
      preparationSeed,
      preparationVersion: 'arena-runtime-v1',
    });
    await expect(store.readState({ generationId: 'generation-1' })).resolves.toMatchObject({
      preparationSeed,
      preparationVersion: 'arena-runtime-v1',
    });
    await expect(store.readState({
      generationId: 'generation-1',
      actorKey: 'user:2',
    })).resolves.toBeNull();
  });

  it('rejects incomplete preparation metadata before writing a reservation', async () => {
    const store = createMemoryGenerationReplayStore();

    await expect(store.reserve({
      actorKey: 'user:1',
      generationRequestId: 'request-invalid',
      generationId: 'generation-invalid',
      payloadHash: 'hash-invalid',
      preparationSeed,
      producerToken,
      now: '2026-08-25T00:00:00.000Z',
      leaseExpiresAt: '2026-08-25T00:01:00.000Z',
    })).rejects.toThrow('MEMORY_GENERATION_PREPARATION_INVALID');
    await expect(store.readState({ generationId: 'generation-invalid' })).resolves.toBeNull();
  });

  it('propagates a fixed content-policy cancel reason through heartbeat and finalization claim', async () => {
    const store = createMemoryGenerationReplayStore();
    await reserve(store);
    await store.markRunning({
      generationId: 'generation-1',
      producerToken,
      now: '2026-08-25T00:00:00.000Z',
      leaseExpiresAt: '2026-08-25T00:01:00.000Z',
    });
    await store.requestCancel({
      generationId: 'generation-1',
      actorKey: 'user:1',
      reason: 'content_policy',
      now: '2026-08-25T00:00:01.000Z',
    });
    await expect(store.requestCancel({
      generationId: 'generation-1',
      actorKey: 'user:1',
      reason: 'user',
      now: '2026-08-25T00:00:01.500Z',
    })).resolves.toEqual({ kind: 'accepted', cancelReason: 'content_policy' });

    await expect(store.heartbeat({
      generationId: 'generation-1',
      producerToken,
      now: '2026-08-25T00:00:02.000Z',
      leaseExpiresAt: '2026-08-25T00:01:02.000Z',
    })).resolves.toEqual({
      owned: true,
      cancelRequested: true,
      cancelReason: 'content_policy',
    });
    await expect(store.claimFinalization({
      generationId: 'generation-1',
      producerToken,
      now: '2026-08-25T00:00:03.000Z',
      leaseExpiresAt: '2026-08-25T00:01:03.000Z',
      terminal: { status: 'completed' },
    })).resolves.toEqual({ kind: 'cancelled', cancelReason: 'content_policy' });
    await expect(store.readState({ generationId: 'generation-1' })).resolves.toMatchObject({
      cancelRequested: true,
      cancelReason: 'content_policy',
      intendedTerminal: { status: 'cancelled', code: 'CONTENT_POLICY_CANCELLED' },
    });
  });

  it('carries a completed terminal intent into an expired-lease claim', async () => {
    const store = createMemoryGenerationReplayStore();
    await reserve(store);
    await store.markRunning({
      generationId: 'generation-1',
      producerToken,
      now: '2026-08-25T00:00:00.000Z',
      leaseExpiresAt: '2026-08-25T00:01:00.000Z',
    });
    await store.claimFinalization({
      generationId: 'generation-1',
      producerToken,
      now: '2026-08-25T00:00:01.000Z',
      leaseExpiresAt: '2026-08-25T00:01:01.000Z',
      terminal: { status: 'completed' },
    });

    await expect(store.claimLeaseExpiry({
      generationId: 'generation-1',
      actorKey: 'user:1',
      reaperToken: 'reaper-token',
      now: '2026-08-25T00:02:00.000Z',
      leaseExpiresAt: '2026-08-25T00:03:00.000Z',
    })).resolves.toMatchObject({
      kind: 'claimed',
      intendedTerminal: { status: 'completed' },
    });
  });

  it('reports trimmed cursors without silently appending from the wrong point', async () => {
    const store = createMemoryGenerationReplayStore({ maxEvents: 2 });
    await reserve(store);
    await store.markRunning({
      generationId: 'generation-1',
      producerToken,
      now: '2026-08-25T00:00:00.000Z',
      leaseExpiresAt: '2026-08-25T00:01:00.000Z',
    });
    await store.appendEvents({
      generationId: 'generation-1',
      producerToken,
      events: [
        { type: 'markdown', data: { chunk: 'a' } },
        { type: 'markdown', data: { chunk: 'b' } },
        { type: 'markdown', data: { chunk: 'c' } },
      ],
      now: '2026-08-25T00:00:01.000Z',
    });
    await expect(store.readAfter({
      generationId: 'generation-1',
      after: '1-0',
      blockMs: 0,
    })).resolves.toMatchObject({
      kind: 'window-lost',
      events: [{ id: '2-0' }, { id: '3-0' }],
    });
    await expect(store.readAfter({
      generationId: 'generation-1',
      after: '2-0',
      blockMs: 0,
    })).resolves.toMatchObject({ kind: 'events', events: [{ id: '3-0' }] });
  });

  it('fences stale producer mutations with a different token', async () => {
    const store = createMemoryGenerationReplayStore();
    await reserve(store);
    await expect(store.markRunning({
      generationId: 'generation-1',
      producerToken: 'stale-token',
      now: '2026-08-25T00:00:00.000Z',
      leaseExpiresAt: '2026-08-25T00:01:00.000Z',
    })).resolves.toEqual({ owned: false, cancelRequested: false });
    await expect(store.appendEvents({
      generationId: 'generation-1',
      producerToken: 'stale-token',
      events: [{ type: 'markdown', data: { chunk: 'must-not-write' } }],
      now: '2026-08-25T00:00:01.000Z',
    })).resolves.toEqual({ owned: false, events: [] });
    await expect(store.readAfter({
      generationId: 'generation-1',
      after: null,
      blockMs: 0,
    })).resolves.toEqual({ kind: 'events', events: [] });
  });

  it('does not let an expired producer renew or mutate the active lifecycle', async () => {
    const store = createMemoryGenerationReplayStore();
    await reserve(store);
    await store.markRunning({
      generationId: 'generation-1',
      producerToken,
      now: '2026-08-25T00:00:00.000Z',
      leaseExpiresAt: '2026-08-25T00:01:00.000Z',
    });

    await expect(store.heartbeat({
      generationId: 'generation-1',
      producerToken,
      now: '2026-08-25T00:02:00.000Z',
      leaseExpiresAt: '2026-08-25T00:03:00.000Z',
    })).resolves.toMatchObject({ owned: false });
    await expect(store.appendEvents({
      generationId: 'generation-1',
      producerToken,
      events: [{ type: 'markdown', data: { chunk: 'stale' } }],
      now: '2026-08-25T00:02:00.000Z',
    })).resolves.toEqual({ owned: false, events: [] });
    await expect(store.claimFinalization({
      generationId: 'generation-1',
      producerToken,
      now: '2026-08-25T00:02:00.000Z',
      leaseExpiresAt: '2026-08-25T00:03:00.000Z',
    })).resolves.toEqual({ kind: 'fenced' });
  });

  it('fences stale running snapshots after the lifecycle becomes terminal', async () => {
    const store = createMemoryGenerationReplayStore();
    await reserve(store);
    await store.markRunning({
      generationId: 'generation-1',
      producerToken,
      now: '2026-08-25T00:00:00.000Z',
      leaseExpiresAt: '2026-08-25T00:01:00.000Z',
    });
    await store.markTerminal({
      generationId: 'generation-1',
      producerToken,
      terminal: { status: 'completed' },
      terminalEvent: { type: 'done', data: { ok: true, status: 'completed' } },
      clearTerminalSnapshot: true,
      now: '2026-08-25T00:00:02.000Z',
    });

    await expect(store.writeSnapshot({
      generationId: 'generation-1',
      producerToken,
      snapshot: {
        status: 'running',
        markdown: 'stale',
        reasoning: '',
        lastEventId: null,
        updatedAt: '2026-08-25T00:00:03.000Z',
      },
      now: '2026-08-25T00:00:03.000Z',
    })).resolves.toEqual({ owned: false });
    await expect(store.writeSnapshot({
      generationId: 'generation-1',
      producerToken,
      snapshot: {
        status: 'completed',
        markdown: 'terminal',
        reasoning: '',
        lastEventId: null,
        updatedAt: '2026-08-25T00:00:04.000Z',
      },
      now: '2026-08-25T00:00:04.000Z',
    })).resolves.toEqual({ owned: true });
    await expect(store.readSnapshot({ generationId: 'generation-1' })).resolves.toMatchObject({
      status: 'completed',
      markdown: 'terminal',
    });
  });

  it('atomically clears an older running snapshot when terminal content exceeds its budget', async () => {
    const store = createMemoryGenerationReplayStore();
    await reserve(store);
    await store.markRunning({
      generationId: 'generation-1',
      producerToken,
      now: '2026-08-25T00:00:00.000Z',
      leaseExpiresAt: '2026-08-25T00:01:00.000Z',
    });
    await store.writeSnapshot({
      generationId: 'generation-1',
      producerToken,
      snapshot: {
        status: 'running',
        markdown: 'stale partial',
        reasoning: '',
        lastEventId: null,
        updatedAt: '2026-08-25T00:00:01.000Z',
      },
      now: '2026-08-25T00:00:01.000Z',
    });

    await store.markTerminal({
      generationId: 'generation-1',
      producerToken,
      terminal: { status: 'failed', code: 'GENERATION_FAILED' },
      terminalEvent: {
        type: 'error',
        data: { ok: false, status: 'failed', code: 'GENERATION_FAILED' },
      },
      clearTerminalSnapshot: true,
      now: '2026-08-25T00:00:02.000Z',
    });

    await expect(store.readSnapshot({ generationId: 'generation-1' })).resolves.toBeNull();
    await expect(store.readState({ generationId: 'generation-1' })).resolves.toMatchObject({
      status: 'failed',
      lastEventId: '1-0',
      snapshot: null,
      terminal: { status: 'failed', code: 'GENERATION_FAILED' },
    });
  });

  it('expires terminal state and its request-id reservation within the configured bound', async () => {
    let timestamp = 0;
    const store = createMemoryGenerationReplayStore({
      terminalTtlMs: 100,
      activeTtlMs: 1_000,
      now: () => timestamp,
    });
    await reserve(store);
    await store.markTerminal({
      generationId: 'generation-1',
      producerToken,
      terminal: { status: 'completed' },
      terminalEvent: { type: 'done', data: { ok: true, status: 'completed' } },
      clearTerminalSnapshot: true,
      now: '2026-08-25T00:00:01.000Z',
    });
    timestamp = 101;

    await expect(store.readState({ generationId: 'generation-1' })).resolves.toBeNull();
    await expect(reserve(store)).resolves.toEqual({
      kind: 'created',
      generationId: 'generation-1',
      preparationSeed,
      preparationVersion: 'arena-runtime-v1',
    });
  });

  it('writes a pre-cancel tombstone for unknown non-room requests and fences later reservations', async () => {
    const store = createMemoryGenerationReplayStore();

    await expect(store.requestCancel({
      generationId: 'generation-precancel',
      actorKey: 'user:1',
      reason: 'user',
      now: '2026-08-25T00:00:00.000Z',
      preCancelRequestId: 'request-precancel',
    })).resolves.toEqual({ kind: 'accepted', cancelReason: 'user' });

    await expect(store.reserve({
      actorKey: 'user:1',
      generationRequestId: 'request-precancel',
      generationId: 'generation-precancel',
      payloadHash: 'payload-first',
      producerToken,
      now: '2026-08-25T00:00:01.000Z',
      leaseExpiresAt: '2026-08-25T00:01:01.000Z',
    })).resolves.toEqual({
      kind: 'reused',
      generationId: 'generation-precancel',
      preparationSeed: null,
      preparationVersion: null,
    });

    await expect(store.reserve({
      actorKey: 'user:1',
      generationRequestId: 'request-precancel',
      generationId: 'generation-precancel',
      payloadHash: 'payload-second',
      producerToken,
      now: '2026-08-25T00:00:02.000Z',
      leaseExpiresAt: '2026-08-25T00:01:02.000Z',
    })).resolves.toEqual({ kind: 'conflict' });
  });
});
