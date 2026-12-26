// @vitest-environment jsdom

import React, { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ArenaGenerationConnectionState } from '@/lib/arena/resumable-generation-client';
import type { ArenaRoomConfigPublishResult, ArenaRoomControllerState } from '@/lib/arena-room/controller';

const mocks = vi.hoisted(() => ({
  openStream: vi.fn(), dispatch: vi.fn(), quickCheck: vi.fn(), shield: vi.fn(),
  updateFromMarkdown: vi.fn(), resolveRandom: vi.fn(), cooldown: vi.fn(), appendHistory: vi.fn(), queryData: vi.fn(),
  roomRuntime: null as unknown,
}));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ setQueryData: mocks.queryData }) }));
vi.mock('@/lib/client-route-adapter', () => ({ useClientRouteAdapter: () => ({ push: vi.fn() }) }));
vi.mock('@/lib/cooldown', () => ({ useProviderModeCooldown: () => ({ isCooldown: false, startCooldown: mocks.cooldown, remainingTime: 0, otherRemainingTime: 0 }) }));
vi.mock('@/lib/sensitive-word-filter', () => ({ quickCheck: mocks.quickCheck }));
vi.mock('@/lib/shield-word-filter', () => ({ applyShieldWords: mocks.shield }));
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/auth')>(),
  authStorage: {
    getAuthHeader: async () => null,
    getActivityHeaders: async () => ({}),
    getOwnedAuthHeaders: async (identity: import('@/lib/auth-identity').AuthIdentity) => Object.freeze({
      identity, headers: Object.freeze({}),
    }),
  },
}));
vi.mock('@/components/arena/hooks/useBattleActions', () => ({ useBattleActions: () => ({ handleResolveRandomPlaceholders: mocks.resolveRandom }) }));
vi.mock('@/components/arena/hooks/useStreamCombatantUpdater', () => ({ useStreamCombatantUpdater: () => ({ updateFromMarkdown: mocks.updateFromMarkdown, retryGenerationUpdate: vi.fn() }) }));
vi.mock('@/lib/arena-room/narrative-history-runtime', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/arena-room/narrative-history-runtime')>(),
  appendArenaNarrativeHistoryResult: mocks.appendHistory,
}));
vi.mock('@/components/arena/multiplayer/useArenaRoom', () => ({ useArenaRoomContext: () => mocks.roomRuntime }));
vi.mock('@/lib/use-generation-api-intent-latch', () => ({ useGenerationApiIntentLatch: () => ({ tryAcquire: () => ({ dispatch: mocks.dispatch }) }) }));
vi.mock('@/lib/arena/resumable-generation-client', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/arena/resumable-generation-client')>(),
  openArenaGenerationStream: mocks.openStream,
}));

import { useBattleEngine } from '@/components/arena/hooks/useBattleEngine';
import { useBattleStore } from '@/components/arena/stores/useBattleStore';
import { formatStreamMetaStatus } from '@/lib/arena/stream-meta';
import { BUILTIN_ARENA_NEWS_PACKAGE_REF, createWebPackageOverlay } from '@mahoshojo/web-package';
import { buildArenaRoomHostWorkspaceBundleFromBattleState } from '@/lib/arena-room/shared-config';
import { arenaRoomHostWorkspaceAuthorityFromSession } from '@/lib/arena-room/host-workspace';
import { ArenaRoomClientError } from '@/lib/arena-room/client';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let current: ReturnType<typeof useBattleEngine>;
let root: Root;
let container: HTMLDivElement;
const Harness = () => {
  const engine = useBattleEngine();
  useEffect(() => { current = engine; });
  return null;
};
const source = '<!doctype html><html><body><svg></svg><script>const SHIELD = "原始HTML";</script></body></html>';
const sse = (event: string, payload: unknown) => `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
const streamHeaders = {
  'Content-Type': 'text/event-stream',
  'x-mahoshojo-generation-id': 'generation-web-test',
  'x-mahoshojo-stream-meta': encodeURIComponent(JSON.stringify({ outputContract: 'web-document', reportFormat: 'web' })),
};

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.roomRuntime = null;
  mocks.quickCheck.mockResolvedValue({ hasSensitiveWords: false, matchDetails: [], detectedWords: [] });
  mocks.shield.mockImplementation((text: string) => ({ filteredText: text.replaceAll('SHIELD', '被替换') }));
  mocks.resolveRandom.mockResolvedValue(undefined);
  mocks.updateFromMarkdown.mockResolvedValue(undefined);
  const initial = useBattleStore.getInitialState();
  useBattleStore.setState({ ...initial, reportFormat: 'web', generationMode: 'stream', battleMode: 'daily', combatants: [{
    type: 'general-character', filename: 'test.json', data: { name: '角色甲' }, isValid: false, isPreset: false,
  }], settings: { ...initial.settings, writeArenaHistory: true, writeCurrentState: false, writeNarrativeHistory: false } });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<Harness />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  useBattleStore.setState(useBattleStore.getInitialState());
});

describe('Markdown completion follows the authoritative terminal', () => {
  it.each([true, false])('separates recovered evidence from Markdown, server confirmed=%s', async confirmed => {
    await act(async () => useBattleStore.setState({ reportFormat: 'markdown' }));
    const body = '# 正文\n' + '完整的故事。'.repeat(40) + '\n';
    const meta = { version: 1, report: { headline: '故事', winner: '角色甲' },
      impacts: [{ characterName: '角色甲', impact: '疲惫' }] };
    const raw = '<!-- MAHOSHOHO_ARENA_META ' + JSON.stringify(meta) + ' -->';
    mocks.openStream.mockResolvedValue(new Response(
      sse('markdown', { chunk: confirmed ? body : body + raw }) +
      (confirmed ? sse('meta', { parseOk: true, raw, meta, rawTruncated: false })
        : sse('meta_error', { parseOk: false, error: '未检测到 MAHOSHOJO_ARENA_META' })) +
      sse('done', { status: 'completed', ok: true }), { headers: { 'Content-Type': 'text/event-stream' } },
    ));
    await act(async () => current.handleGenerate());
    const state = useBattleStore.getState();
    expect(state.streamingMarkdown).toBe(body);
    expect(state.streamUpdateMetaDebug).toMatchObject({ parseOk: confirmed, raw, meta: confirmed ? meta : null });
    expect(formatStreamMetaStatus(state.streamUpdateMetaDebug!)).toBe(confirmed
      ? '容错恢复成功（MAHOSHOHO_ARENA_META → MAHOSHOJO_ARENA_META）' : '解析失败');
  });

  it('accepts completed text without inventing a Markdown heading requirement', async () => {
    const initial = useBattleStore.getState();
    await act(async () => useBattleStore.setState({ reportFormat: 'markdown',
      settings: { ...initial.settings, writeArenaHistory: false, writeCurrentState: false } }));
    const body = '完整的普通叙事正文，没有二级标题。'.repeat(15);
    mocks.openStream.mockResolvedValue(new Response(
      sse('markdown', { chunk: body }) + sse('done', { status: 'completed', ok: true }),
      { headers: { 'Content-Type': 'text/event-stream' } },
    ));
    await act(async () => current.handleGenerate());
    expect(useBattleStore.getState().streamingMarkdown).toBe(body);
    expect(useBattleStore.getState().error).toBeFalsy();
  });

  it.each(['failed', 'missing'])('does not update cards or repeat generation with a %s done event', async (terminal) => {
    await act(async () => useBattleStore.setState({ reportFormat: 'markdown' }));
    const body = '# 开场\n\n## 已有小标题\n' + '未完成正文'.repeat(40);
    mocks.openStream.mockResolvedValue(new Response(
      sse('markdown', { chunk: body }) + (terminal === 'failed' ? sse('done', { status: 'failed', ok: false }) : ''),
      { headers: { 'Content-Type': 'text/event-stream' } },
    ));
    await act(async () => current.handleGenerate());
    expect(useBattleStore.getState().streamingMarkdown).toBe(body);
    expect(useBattleStore.getState().error).toContain(terminal === 'failed' ? '未成功完成' : '未收到 done');
    expect(mocks.updateFromMarkdown).not.toHaveBeenCalled();
    if (terminal === 'failed') expect(mocks.cooldown).not.toHaveBeenCalled();
    // Unknown connection state may still have a live producer; preserve the existing throttle.
    else expect(mocks.cooldown).toHaveBeenCalledTimes(1);
    expect(mocks.openStream).toHaveBeenCalledTimes(1);
  });
});

describe('single-player Web generation integration', () => {
  it('freezes a package ref and preserves exact overlay bytes across stream completion', async () => {
    const content = ' \n' + '<!doctype html><html><head><title>故事</title></head><body>SHIELD 原始故事</body></html>' + '\n ';
    const { generatedContent: _content, ...artifact } = await createWebPackageOverlay(BUILTIN_ARENA_NEWS_PACKAGE_REF, content);
    expect(_content).toBe(content);
    await act(async () => useBattleStore.getState().setWebPackageRef(BUILTIN_ARENA_NEWS_PACKAGE_REF));
    mocks.openStream.mockResolvedValue(new Response(
      sse('markdown', { chunk: content }) + sse('done', { status: 'completed', ok: true, webPackage: artifact }),
      { headers: { ...streamHeaders, 'x-mahoshojo-stream-meta': encodeURIComponent(JSON.stringify({ outputContract: 'web-package-target', reportFormat: 'web', webPackageRef: BUILTIN_ARENA_NEWS_PACKAGE_REF })) } },
    ));
    await act(async () => current.handleGenerate());
    expect(mocks.openStream.mock.calls[0][0].body.webPackageRef).toEqual(BUILTIN_ARENA_NEWS_PACKAGE_REF);
    expect(useBattleStore.getState()).toMatchObject({ streamingMarkdown: content, resultWebPackage: artifact, resultWebReady: true });
  });

  it.each([
    ['missing', sse('meta_error', { parseOk: false, error: 'missing-meta' })],
    ['superseded', sse('meta', { parseOk: true, meta: { version: 1, report: { headline: '旧标题', winner: '角色甲' }, impacts: [{ characterName: '角色甲', impact: '不得应用' }] } }) + sse('meta_error', { parseOk: false, error: 'invalid-latest-meta' })],
    ['invalid report', sse('meta', { parseOk: true, meta: { version: 1, report: { headline: ' ', winner: '角色甲' }, impacts: [{ characterName: '角色甲', impact: '不得应用', currentStateSummary: '不得应用' }] } })],
    ['invalid version', sse('meta', { parseOk: true, meta: { version: 2, report: { headline: '标题', winner: '角色甲' } } })],
  ])('keeps a completed package playable with %s metadata and preserves body history while disabling automatic role and ranking effects', async (_label, metaEvent) => {
    const { generatedContent: content, ...artifact } = await createWebPackageOverlay(BUILTIN_ARENA_NEWS_PACKAGE_REF, source);
    const original = useBattleStore.getState().combatants;
    await act(async () => {
      useBattleStore.getState().setWebPackageRef(BUILTIN_ARENA_NEWS_PACKAGE_REF);
      useBattleStore.setState({ settings: { ...useBattleStore.getState().settings, writeArenaHistory: true, writeCurrentState: true, writeNarrativeHistory: true } });
    });
    mocks.openStream.mockResolvedValue(new Response(
      sse('markdown', { chunk: content }) + metaEvent
        + sse('ranking', { success: true, generationId: 'generation-web-test', state: 'ready', snapshot: { status: 'completed', combatantCount: 1 }, participants: [] })
        + sse('done', { status: 'completed', ok: true, webPackage: artifact }),
      { headers: { ...streamHeaders, 'x-mahoshojo-stream-meta': encodeURIComponent(JSON.stringify({ outputContract: 'web-package-target', reportFormat: 'web', webPackageRef: BUILTIN_ARENA_NEWS_PACKAGE_REF })) } },
    ));
    await act(async () => current.handleGenerate());
    expect(useBattleStore.getState()).toMatchObject({ streamingMarkdown: content, resultWebPackage: artifact, resultWebReady: true, latestAiImpacts: null, updatedCombatants: [], lastGenerationRepairContext: null });
    expect(useBattleStore.getState().combatants).toEqual(original);
    expect(useBattleStore.getState().error).toContain('可体验和导出');
    expect(mocks.updateFromMarkdown).not.toHaveBeenCalled(); expect(mocks.appendHistory).toHaveBeenCalledExactlyOnceWith({ title: 'Web 战报', contentMarkdown: content, generationId: 'generation-web-test' }, expect.any(Function)); expect(mocks.queryData).not.toHaveBeenCalled();
    expect(mocks.openStream).toHaveBeenCalledOnce(); expect(mocks.cooldown).toHaveBeenCalledOnce();
  });

  it('preserves automatic history, role and ranking updates for valid package metadata', async () => {
    const { generatedContent: content, ...artifact } = await createWebPackageOverlay(BUILTIN_ARENA_NEWS_PACKAGE_REF, source);
    await act(async () => {
      useBattleStore.getState().setWebPackageRef(BUILTIN_ARENA_NEWS_PACKAGE_REF);
      useBattleStore.setState({ settings: { ...useBattleStore.getState().settings, writeNarrativeHistory: true } });
    });
    const ranking = { success: true, generationId: 'generation-web-test', state: 'ready', snapshot: { status: 'completed', combatantCount: 1 }, participants: [] };
    mocks.openStream.mockResolvedValue(new Response(
      sse('markdown', { chunk: content }) + sse('meta', { parseOk: true, meta: { version: 1, report: { headline: '标题', winner: '角色甲' }, impacts: [{ characterName: '角色甲', impact: '成长' }] } })
        + sse('ranking', ranking) + sse('done', { status: 'completed', ok: true, webPackage: artifact }),
      { headers: { ...streamHeaders, 'x-mahoshojo-stream-meta': encodeURIComponent(JSON.stringify({ outputContract: 'web-package-target', reportFormat: 'web', webPackageRef: BUILTIN_ARENA_NEWS_PACKAGE_REF })) } },
    ));
    await act(async () => current.handleGenerate());
    expect(useBattleStore.getState().error).toBeFalsy(); expect(useBattleStore.getState().resultWebReady).toBe(true);
    expect(mocks.updateFromMarkdown).toHaveBeenCalledOnce(); expect(mocks.appendHistory).toHaveBeenCalledOnce();
    expect(mocks.queryData).toHaveBeenCalledWith(['arenaGenerationRanking', ranking.generationId], ranking);
  });

  it('keeps a non-stream package fallback and body history while ignoring supplied role updates', async () => {
    const { generatedContent: content, ...webPackage } = await createWebPackageOverlay(BUILTIN_ARENA_NEWS_PACKAGE_REF, source);
    const original = useBattleStore.getState().combatants;
    await act(async () => {
      useBattleStore.getState().setGenerationMode('non-stream');
      useBattleStore.getState().setWebPackageRef(BUILTIN_ARENA_NEWS_PACKAGE_REF);
      useBattleStore.setState({ settings: { ...useBattleStore.getState().settings, writeArenaHistory: true, writeCurrentState: true, writeNarrativeHistory: true } });
    });
    const report = { reportFormat: 'web', webPackage, headline: '', article: { body: content, analysis: '' }, officialReport: { winner: '', conclusion: '' }, reporterInfo: { name: '记者', publication: 'Arena' } };
    mocks.dispatch.mockResolvedValue(Response.json({ report, generationId: 'generation-package', impacts: [{ characterName: '角色甲', impact: '不得应用' }],
      updatedCombatants: [{ index: 0, data: { name: '角色甲', signature: '不得应用', currentState: '不得应用' } }] }));
    await act(async () => current.handleGenerate());
    expect(useBattleStore.getState()).toMatchObject({ resultWebReady: true, resultWebPackage: webPackage, latestAiImpacts: null, updatedCombatants: [], lastGenerationRepairContext: null });
    expect(useBattleStore.getState().newsReport?.headline).toBe(''); expect(useBattleStore.getState().newsReport?.officialReport.winner).toBe('');
    expect(useBattleStore.getState().combatants).toEqual(original); expect(useBattleStore.getState().error).toContain('可体验和导出');
    expect(mocks.appendHistory).toHaveBeenCalledOnce(); expect(mocks.appendHistory.mock.calls[0][0]).toMatchObject({ contentMarkdown: content, generationId: 'generation-package' }); expect(mocks.updateFromMarkdown).not.toHaveBeenCalled(); expect(mocks.dispatch).toHaveBeenCalledOnce();
  });

  it('keeps package content inert when a completed stream omits its artifact', async () => {
    await act(async () => useBattleStore.getState().setWebPackageRef(BUILTIN_ARENA_NEWS_PACKAGE_REF));
    mocks.openStream.mockResolvedValue(new Response(sse('markdown', { chunk: source }) + sse('done', { status: 'completed', ok: true }), {
      headers: { ...streamHeaders, 'x-mahoshojo-stream-meta': encodeURIComponent(JSON.stringify({ outputContract: 'web-package-target', reportFormat: 'web', webPackageRef: BUILTIN_ARENA_NEWS_PACKAGE_REF })) },
    }));
    await act(async () => current.handleGenerate());
    expect(useBattleStore.getState().resultWebReady).toBe(false);
  });

  it('uses a recovered generation contract instead of the current package selection', async () => {
    await act(async () => useBattleStore.getState().setWebPackageRef(BUILTIN_ARENA_NEWS_PACKAGE_REF));
    mocks.openStream.mockResolvedValue(new Response(
      sse('snapshot', { markdown: source, status: 'completed' }) + sse('done', { status: 'completed', ok: true }),
      { headers: streamHeaders },
    ));
    await act(async () => current.handleGenerate());
    expect(useBattleStore.getState()).toMatchObject({ streamingMarkdown: source, resultWebReady: true, resultWebPackage: null });
  });

  it('restores a persisted package snapshot without stream metadata headers and preserves original bytes', async () => {
    const { generatedContent: content, ...artifact } = await createWebPackageOverlay(BUILTIN_ARENA_NEWS_PACKAGE_REF, ' \n' + '<!doctype html><html><head><title>历史故事</title></head><body>SHIELD 原始数据</body></html>' + '\n ');
    await act(async () => useBattleStore.getState().setReportFormat('markdown'));
    mocks.openStream.mockResolvedValue(new Response(
      sse('snapshot', { markdown: content, status: 'completed' }) + sse('done', { status: 'completed', ok: true, webPackage: artifact }),
      { headers: { 'Content-Type': 'text/event-stream' } },
    ));
    await act(async () => current.handleGenerate());
    expect(useBattleStore.getState()).toMatchObject({ streamingMarkdown: content, resultReportFormat: 'web', resultWebReady: true, resultWebPackage: artifact });
  });

  it('preserves a non-stream package descriptor and clears selection when returning to Markdown', async () => {
    const content = '<!doctype html><html><head><title>故事</title></head><body>SHIELD 原始故事</body></html>';
    const { generatedContent: _content, ...webPackage } = await createWebPackageOverlay(BUILTIN_ARENA_NEWS_PACKAGE_REF, content);
    expect(_content).toBe(content);
    await act(async () => {
      useBattleStore.getState().setGenerationMode('non-stream');
      useBattleStore.getState().setWebPackageRef(BUILTIN_ARENA_NEWS_PACKAGE_REF);
    });
    const report = { reportFormat: 'web', webPackage, headline: '故事', article: { body: content, analysis: '' }, officialReport: { winner: '角色甲', conclusion: '' }, reporterInfo: { name: '记者', publication: 'Arena' } };
    mocks.dispatch.mockResolvedValue(Response.json({ report, updatedCombatants: [], generationId: 'generation-package' }));
    await act(async () => current.handleGenerate());
    expect(JSON.parse(mocks.dispatch.mock.calls[0][1].body).webPackageRef).toEqual(BUILTIN_ARENA_NEWS_PACKAGE_REF);
    expect(useBattleStore.getState()).toMatchObject({ newsReport: report, resultWebPackage: webPackage, resultWebReady: true });
    await act(async () => useBattleStore.getState().setReportFormat('markdown'));
    expect(useBattleStore.getState().webPackageRef).toBeNull();
    expect(useBattleStore.getState().resultWebPackage).toEqual(webPackage);
  });

  it('keeps raw HTML inert until a successful completed done, without shield mutations', async () => {
    let producer!: ReadableStreamDefaultController<Uint8Array>;
    mocks.openStream.mockResolvedValue(new Response(new ReadableStream<Uint8Array>({ start(controller) { producer = controller; } }), { headers: streamHeaders }));
    let generation!: Promise<void>;
    await act(async () => {
      generation = current.handleGenerate();
      await vi.waitFor(() => expect(mocks.openStream).toHaveBeenCalled());
      producer.enqueue(new TextEncoder().encode(sse('markdown', { chunk: source })));
      await vi.waitFor(() => expect(useBattleStore.getState().streamingMarkdown).toBe(source));
    });
    expect(useBattleStore.getState().resultWebReady).toBe(false);
    expect(useBattleStore.getState().isGenerating).toBe(true);
    // Changing the next draft must not change the current request or its result format.
    await act(async () => {
      useBattleStore.getState().setReportFormat('markdown');
      producer.enqueue(new TextEncoder().encode(sse('done', { status: 'completed', ok: true })));
      producer.close();
      await generation;
    });
    expect(mocks.openStream.mock.calls[0][0].body.reportFormat).toBe('web');
    expect(useBattleStore.getState()).toMatchObject({ streamingMarkdown: source, resultReportFormat: 'web', resultWebReady: true, isGenerating: false });
    expect(mocks.updateFromMarkdown).toHaveBeenCalledOnce();
    expect(mocks.shield.mock.calls.some(([text]) => text === source)).toBe(false);
  });

  it.each([
    ['cancelled', sse('done', { status: 'cancelled', ok: false })],
    ['cancelled even if ok is true', sse('done', { status: 'cancelled', ok: true })],
    ['failed done', sse('done', { status: 'completed', ok: false })],
    ['missing status', sse('done', { ok: true })],
    ['server error', sse('error', { error: 'Provider failed' })],
    ['incomplete stream', ''],
  ])('does not execute or reconcile partial source after %s', async (_label, terminal) => {
    const partial = '<html><script>const SHIELD = 1;';
    mocks.openStream.mockResolvedValue(new Response(sse('markdown', { chunk: partial }) + terminal, { headers: streamHeaders }));
    await act(async () => current.handleGenerate());
    expect(useBattleStore.getState()).toMatchObject({ streamingMarkdown: partial, resultWebReady: false, isGenerating: false });
    expect(mocks.updateFromMarkdown).not.toHaveBeenCalled();
  });

  it('keeps a user-aborted stream non-executable', async () => {
    mocks.openStream.mockImplementation(async ({ signal }: { signal: AbortSignal }) => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(sse('markdown', { chunk: source })));
        signal.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')), { once: true });
      },
    }), { headers: streamHeaders }));
    let generation!: Promise<void>;
    await act(async () => {
      generation = current.handleGenerate();
      await vi.waitFor(() => expect(useBattleStore.getState().streamingMarkdown).toBe(source));
      current.stopGeneration();
      await generation;
    });
    expect(useBattleStore.getState().resultWebReady).toBe(false);
    expect(mocks.updateFromMarkdown).not.toHaveBeenCalled();
  });

  it('publishes recovery status separately from the error message', async () => {
    let producer!: ReadableStreamDefaultController<Uint8Array>;
    let onStateChange!: (state: ArenaGenerationConnectionState) => void;
    mocks.openStream.mockImplementation(async (options: {
      onStateChange: (state: ArenaGenerationConnectionState) => void;
    }) => {
      onStateChange = options.onStateChange;
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          producer = controller;
        },
      }), { headers: streamHeaders });
    });

    let generation!: Promise<void>;
    await act(async () => {
      generation = current.handleGenerate();
      await vi.waitFor(() => expect(mocks.openStream).toHaveBeenCalled());
    });

    await act(async () => onStateChange('resuming'));
    expect(useBattleStore.getState()).toMatchObject({
      arenaGenerationConnectionState: 'resuming',
      error: null,
    });

    await act(async () => {
      onStateChange('generating');
      expect(useBattleStore.getState().error).toBeNull();
      producer.enqueue(new TextEncoder().encode(sse('markdown', { chunk: '# 恢复后的战报' })));
      producer.enqueue(new TextEncoder().encode(sse('done', { status: 'completed', ok: true })));
      producer.close();
      await generation;
    });

    expect(useBattleStore.getState().arenaGenerationConnectionState).toBeNull();
  });

  it('checks replay snapshots before allowing completed HTML to execute', async () => {
    const replaySource = '<html><script>const value = "FORBIDDEN";</script></html>';
    mocks.quickCheck.mockImplementation(async (text: string) => ({
      hasSensitiveWords: text.includes('FORBIDDEN'),
      detectedWords: ['FORBIDDEN'],
      matchDetails: [{ startIndex: text.indexOf('FORBIDDEN') }],
    }));
    mocks.openStream.mockResolvedValue(new Response(
      sse('snapshot', { markdown: replaySource, status: 'completed' }) + sse('done', { status: 'completed', ok: true }),
      { headers: streamHeaders },
    ));
    await act(async () => current.handleGenerate());
    expect(mocks.quickCheck).toHaveBeenCalledWith(replaySource);
    expect(useBattleStore.getState().resultWebReady).toBe(false);
    expect(mocks.updateFromMarkdown).not.toHaveBeenCalled();
  });

  it('preserves non-stream Web fields and original executable source', async () => {
    await act(async () => useBattleStore.getState().setGenerationMode('non-stream'));
    const report = { reportFormat: 'web', webHtml: source, headline: '权威标题', article: { body: source, analysis: '' }, officialReport: { winner: '角色甲', conclusion: '' }, reporterInfo: { name: '记者', publication: 'Arena' } };
    mocks.dispatch.mockResolvedValue(new Response(JSON.stringify({ report, updatedCombatants: [], generationId: 'generation-web-test' }), { headers: { 'Content-Type': 'application/json' } }));
    await act(async () => current.handleGenerate());
    expect(JSON.parse(mocks.dispatch.mock.calls[0][1].body).reportFormat).toBe('web');
    expect(useBattleStore.getState().newsReport).toMatchObject(report);
    expect(useBattleStore.getState()).toMatchObject({ resultReportFormat: 'web', resultWebReady: true, isGenerating: false });
    expect(mocks.shield.mock.calls.some(([text]) => text === source)).toBe(false);
  });
});

/**
 * telemetry 恢复：原先这组性质是用 grep `useBattleEngine.ts` 的源码守住���
 * （`tests/arena-snapshot-telemetry-restore.test.ts`，按 `indexOf("if (event === 'snapshot')")`
 * 切分支再断言里面出现过 `applyTelemetryPayload`）。那种写法只要有人调整 SSE 分支的顺序、
 * 或把调用挪进一个 helper，就会红，而行为一点没变。
 *
 * 换成真的驱动一次流之后，守的是同一组性质但从「源码长什么样」变成「状态变成什么」：
 * snapshot bootstrap 必须把 telemetry 恢复到 store；`telemetry` 事件与它共用同一份
 * 公开契约字段；旧 replay 存量仍可能只发内部字段 `model`，必须继续被接受。
 *
 * 前提是这三个字段在生成开始时被重置为 `null`（`useBattleEngine` 的 reset 段），
 * 且本文件的 `streamHeaders` **不带** `ai.model`——所以下面的断言是真实的
 * null → 值 转变，而不是「本来就是这个值」。
 */
describe('telemetry restore across snapshot bootstrap and telemetry events', () => {
  const telemetryFields = () => {
    const { streamAiModel, streamAiUsage, streamNarrativeHistoryReadCount } = useBattleStore.getState();
    return { streamAiModel, streamAiUsage, streamNarrativeHistoryReadCount };
  };

  it('starts from null so the assertions below are real transitions', () => {
    expect(telemetryFields()).toEqual({
      streamAiModel: null,
      streamAiUsage: null,
      streamNarrativeHistoryReadCount: null,
    });
  });

  it('restores model, usage and narrative count from the snapshot telemetry payload', async () => {
    mocks.openStream.mockResolvedValue(new Response(
      sse('snapshot', {
        markdown: '# 恢复的战报',
        status: 'completed',
        telemetry: {
          usage: { promptTokens: 11, completionTokens: 22, totalTokens: 33 },
          narrativeHistoryReadCount: 4,
          aiModel: 'arena-model-x',
        },
      }) + sse('done', { status: 'completed', ok: true }),
      { headers: streamHeaders },
    ));

    await act(async () => current.handleGenerate());

    expect(telemetryFields()).toEqual({
      streamAiModel: 'arena-model-x',
      streamAiUsage: { promptTokens: 11, completionTokens: 22, totalTokens: 33 },
      streamNarrativeHistoryReadCount: 4,
    });
  });

  it('does not fabricate telemetry when the snapshot carries none', async () => {
    mocks.openStream.mockResolvedValue(new Response(
      sse('snapshot', { markdown: '# 无 telemetry 的战报', status: 'completed' })
      + sse('done', { status: 'completed', ok: true }),
      { headers: streamHeaders },
    ));

    await act(async () => current.handleGenerate());

    expect(useBattleStore.getState().streamingMarkdown).toBe('# 无 telemetry 的战报');
    expect(telemetryFields()).toEqual({
      streamAiModel: null,
      streamAiUsage: null,
      streamNarrativeHistoryReadCount: null,
    });
  });

  it('applies the same public contract from a standalone telemetry event', async () => {
    mocks.openStream.mockResolvedValue(new Response(
      sse('telemetry', {
        usage: { promptTokens: 5, completionTokens: 6, totalTokens: 11 },
        narrativeHistoryReadCount: 9,
        aiModel: 'arena-model-y',
      }) + sse('done', { status: 'completed', ok: true }),
      { headers: streamHeaders },
    ));

    await act(async () => current.handleGenerate());

    expect(telemetryFields()).toEqual({
      streamAiModel: 'arena-model-y',
      streamAiUsage: { promptTokens: 5, completionTokens: 6, totalTokens: 11 },
      streamNarrativeHistoryReadCount: 9,
    });
  });

  it('keeps accepting the legacy replay field model, and prefers aiModel when both arrive', async () => {
    mocks.openStream.mockResolvedValue(new Response(
      sse('telemetry', { model: 'legacy-model', narrativeHistoryReadCount: 1 })
      + sse('telemetry', { aiModel: 'new-model', model: 'legacy-model' })
      + sse('done', { status: 'completed', ok: true }),
      { headers: streamHeaders },
    ));

    await act(async () => current.handleGenerate());

    expect(useBattleStore.getState().streamAiModel).toBe('new-model');
  });

  it('sanitizes the restored model name through the shield-word filter', async () => {
    mocks.openStream.mockResolvedValue(new Response(
      sse('snapshot', {
        markdown: '# 战报',
        status: 'completed',
        telemetry: { aiModel: 'SHIELD-model' },
      }) + sse('done', { status: 'completed', ok: true }),
      { headers: streamHeaders },
    ));

    await act(async () => current.handleGenerate());

    expect(useBattleStore.getState().streamAiModel).toBe('被替换-model');
    expect(mocks.shield).toHaveBeenCalledWith('SHIELD-model');
  });
});

describe('战报首次可预览通知', () => {
  it('Markdown首段发出一次通知，后续分片与完成保持同一请求身份', async () => {
    let producer!: ReadableStreamDefaultController<Uint8Array>;
    mocks.openStream.mockResolvedValue(new Response(new ReadableStream<Uint8Array>({
      start(controller) { producer = controller; },
    }), { headers: { 'Content-Type': 'text/event-stream' } }));
    await act(async () => useBattleStore.setState({ reportFormat: 'markdown' }));
    let generation!: Promise<void>;
    await act(async () => {
      generation = current.handleGenerate();
      await vi.waitFor(() => expect(mocks.openStream).toHaveBeenCalled());
    });
    expect(useBattleStore.getState().resultNavigation).toBeNull();
    await act(async () => {
      producer.enqueue(new TextEncoder().encode(sse('markdown', { chunk: '首段可预览正文' })));
      await vi.waitFor(() => expect(useBattleStore.getState().resultNavigation).toBeTruthy());
    });
    const first = useBattleStore.getState().resultNavigation;
    expect(first?.request).toEqual({ generationRequestId: mocks.openStream.mock.calls[0][0].generationRequestId });
    await act(async () => {
      producer.enqueue(new TextEncoder().encode(sse('markdown', { chunk: '后续正文'.repeat(40) }) + sse('done', { status: 'completed', ok: true })));
      producer.close(); await generation;
    });
    expect(useBattleStore.getState().resultNavigation).toBe(first);
    expect(first?.signal?.aborted).toBe(false);
  });

  it('HTML原始源码不触发，只有权威完成可预览时发出通知', async () => {
    let producer!: ReadableStreamDefaultController<Uint8Array>;
    mocks.openStream.mockResolvedValue(new Response(new ReadableStream<Uint8Array>({
      start(controller) { producer = controller; },
    }), { headers: streamHeaders }));
    let generation!: Promise<void>;
    await act(async () => {
      generation = current.handleGenerate();
      await vi.waitFor(() => expect(mocks.openStream).toHaveBeenCalled());
      producer.enqueue(new TextEncoder().encode(sse('markdown', { chunk: source })));
      await vi.waitFor(() => expect(useBattleStore.getState().streamingMarkdown).toBe(source));
    });
    expect(useBattleStore.getState().resultNavigation).toBeNull();
    await act(async () => {
      producer.enqueue(new TextEncoder().encode(sse('done', { status: 'completed', ok: true })));
      producer.close(); await generation;
    });
    expect(useBattleStore.getState().resultWebReady).toBe(true);
    expect(useBattleStore.getState().resultNavigation).toBeTruthy();
    expect(useBattleStore.getState().resultNavigation?.signal?.aborted).toBe(false);
  });

  it('取消保留的HTML残文不生成导航通知', async () => {
    mocks.openStream.mockImplementation(async ({ signal }: { signal: AbortSignal }) => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(sse('markdown', { chunk: source })));
        signal.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')), { once: true });
      },
    }), { headers: streamHeaders }));
    await act(async () => {
      const generation = current.handleGenerate();
      await vi.waitFor(() => expect(useBattleStore.getState().streamingMarkdown).toBe(source));
      current.stopGeneration(); await generation;
    });
    expect(useBattleStore.getState().resultNavigation).toBeNull();
  });
});

describe('legacy Web consumer with the actual companion producer', () => {
  it.each(['structured', 'web', 'package', 'failed'])('keeps no-opt-in useBattleEngine behavior (%s)', async (kind) => {
    const { createArenaCompanionService } = await import('@mahoshojo/hosted-runtime/arena-companion');
    const generationId = `arena_${'a'.repeat(64)}`;
    const requestId = 'request-web-companion';
    const html = '<!doctype html><html><head><title>故事</title></head><body>SHIELD 原始故事</body></html>';
    const { generatedContent, ...artifact } = await createWebPackageOverlay(BUILTIN_ARENA_NEWS_PACKAGE_REF, html);
    expect(generatedContent).toBe(html);
    const report = { headline: 'SHIELD 故事', article: { body: 'SHIELD 正文', analysis: '独立点评' }, officialReport: { winner: '角色甲', conclusion: '结论' } };
    const metadata = { reportFormat: kind === 'structured' ? 'markdown' : 'web', outputContract: kind === 'structured' ? 'structured-report' : kind === 'package' ? 'web-package-target' : 'web-document', reporterInfo: { name: '记者', publication: 'Arena' }, ...(kind === 'package' ? { webPackageRef: BUILTIN_ARENA_NEWS_PACKAGE_REF } : {}) };
    const forbidden = async () => { throw new Error('Unexpected extra generation'); };
    const service = createArenaCompanionService({
      generationService: {
        create: forbidden, createSubscription: forbidden, cancelRequest: forbidden, lookup: forbidden, resume: forbidden, status: forbidden, cancel: forbidden,
        createParsedSubscription: async () => ({
          generationId, generationRequestId: requestId,
          headers: { 'X-Mahoshojo-Stream-Meta': encodeURIComponent(JSON.stringify(metadata)), 'X-Mahoshojo-Generation-Id': generationId },
          events: new ReadableStream({ start(controller) {
            controller.enqueue({ id: '1-0', type: 'snapshot', data: { markdown: kind === 'structured' ? JSON.stringify(report) : html } });
            controller.enqueue({ id: '2-0', type: 'meta', data: { meta: { report: { headline: report.headline, winner: '角色甲' } } } });
            if (kind === 'failed') controller.enqueue({ id: '3-0', type: 'error', data: { code: 'GENERATION_FAILED', error: '明确的生成失败' } });
            else controller.enqueue({ id: '3-0', type: 'done', data: { ok: true, status: 'completed', ...(kind === 'package' ? { webPackage: artifact } : {}) } });
            controller.close();
          } }),
        }),
      }, projectUpdatedCombatants: async () => [],
    });
    await act(async () => {
      const initial = useBattleStore.getState();
      useBattleStore.setState({ generationMode: 'non-stream', reportFormat: kind === 'structured' ? 'markdown' : 'web', settings: { ...initial.settings, writeArenaHistory: false, writeCurrentState: false } });
      if (kind === 'package') useBattleStore.getState().setWebPackageRef(BUILTIN_ARENA_NEWS_PACKAGE_REF);
    });
    mocks.dispatch.mockImplementation(async (path: string, init: RequestInit) => {
      expect(new Headers(init.headers).has('X-Mahoshojo-Arena-Companion-Protocol')).toBe(false);
      const response = await service.generate(new Request(`https://fixture.invalid${path}`, init));
      expect(response.headers.has('X-Mahoshojo-Arena-Companion-Protocol')).toBe(false);
      return response;
    });
    await act(async () => current.handleGenerate());
    expect(mocks.dispatch).toHaveBeenCalledOnce();
    const state = useBattleStore.getState();
    if (kind === 'failed') { expect(state.error).toContain('明确的生成失败'); expect(state.newsReport).toBeNull(); }
    else {
      expect(state.error).toBeFalsy(); expect(state.updatedCombatants).toEqual([]);
      if (kind === 'structured') expect(state.newsReport).toMatchObject({ headline: '被替换 故事', article: { body: '被替换 正文', analysis: '独立点评' } });
      else { expect(state.newsReport!.article.body).toBe(html); expect(state.resultWebReady).toBe(true); }
      if (kind === 'package') { expect(state.resultWebPackage).toEqual(artifact); expect(state.newsReport).not.toHaveProperty('webHtml'); }
    }
  });
});


describe('多人发布确认与拒绝的真实生成入口', () => {
  const prepareRoom = async () => {
    await act(async () => useBattleStore.setState({ reportFormat: 'markdown' }));
    const bundle = await buildArenaRoomHostWorkspaceBundleFromBattleState(useBattleStore.getState());
    const sharedConfig = bundle.sharedConfig;
    const host = { userId: 'host-1', role: 'host' as const, displayName: '房主', membershipState: 'active' as const };
    const state: ArenaRoomControllerState = {
      phase: 'connected', rooms: [], notice: null, error: null, unknownOperation: null,
      proposalOperation: null, proposalResultUnknown: false, configPublishPending: false, configPublishResultUnknown: false,
      managementOperation: null, managementResultUnknown: false,
      session: { protocolVersion: 1, roomId: 'room-1', roomEpoch: 'epoch-1', self: host,
        snapshot: { protocolVersion: 1, schemaVersion: 1, roomId: 'room-1', roomEpoch: 'epoch-1', revision: 4,
          controlSeq: 8, sharedConfig, members: [host], proposals: [], activeGeneration: null } },
      generation: { mirror: null, phase: 'idle', status: null, authoritativeMarkdown: '', markdown: '', storyCursor: null,
        gap: null, finalAuthoritative: false, generationRecordId: null, errorCode: null, recoveryCode: null,
        pendingRequestId: null, startResultUnknown: false },
    };
    const publishConfig = vi.fn(async (): Promise<ArenaRoomConfigPublishResult> => ({ kind: 'confirmed', session: state.session! }));
    const startGeneration = vi.fn(async () => {});
    const capturePublished = vi.fn();
    mocks.roomRuntime = { state, controller: { getSnapshot: () => state, publishConfig, startGeneration },
      hostWorkspace: { compare: () => ({ kind: 'dirty', reasons: ['baseline-missing'], current: bundle }),
        canAutoPublish: () => true, settledAuthority: () => arenaRoomHostWorkspaceAuthorityFromSession(state.session), capturePublished },
      hostReconciliation: { state: { kind: 'synced', revision: 4, message: '已同步' }, reconcilePublished: vi.fn() },
    };
    await act(async () => root.render(<Harness />));
    return { state, bundle, publishConfig, startGeneration, capturePublished };
  };

  it('相同配置的幂等发布不递增版本也可继续生成一次', async () => {
    const { state, publishConfig, startGeneration, capturePublished } = await prepareRoom();
    await act(async () => current.handleGenerate());
    expect(useBattleStore.getState().error).toBeFalsy();
    expect(publishConfig).toHaveBeenCalledOnce();
    expect(capturePublished).toHaveBeenCalledOnce();
    expect(startGeneration).toHaveBeenCalledOnce();
    expect(startGeneration).toHaveBeenCalledWith(expect.objectContaining({ expectedRevision: 4, expectedControlSeq: 8,
      sharedConfig: state.session!.snapshot.sharedConfig }));
    expect(mocks.openStream).not.toHaveBeenCalled();
  });

  it.each([
    ['rejected', 'ROOM_CONFLICT', 409, '房间配置已发生变化，请重新同步'],
    ['rejected', 'ROOM_REFERENCE_STALE', 409, '情景预设已更新，请重新选择对应情景'],
    ['unknown', 'ROOM_RESULT_UNKNOWN', 503, '请求可能已提交，请先确认房间状态'],
  ] as const)('%s/%s 保留原始错误，不继续生成或伪造发布成功', async (kind, code, status, message) => {
    const { publishConfig, startGeneration, capturePublished } = await prepareRoom();
    publishConfig.mockResolvedValueOnce({ kind, error: new ArenaRoomClientError(code, status, message) });
    await act(async () => current.handleGenerate());
    expect(useBattleStore.getState().error).toContain(message);
    expect(startGeneration).not.toHaveBeenCalled();
    expect(capturePublished).not.toHaveBeenCalled();
    expect(publishConfig).toHaveBeenCalledOnce();
    expect(mocks.openStream).not.toHaveBeenCalled();
  });
});
