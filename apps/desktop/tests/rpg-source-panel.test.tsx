// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CardLibraryModalProps } from '@mahoshojo/ui-web/card-library';
import type { RandomCharacterReader, RpgProvider } from '@mahoshojo/ui-web/rpg/ports';
import { RpgLibrary, RpgSourcePanel } from '../src/features/rpg/RpgSourcePanel';

const boundary = vi.hoisted(() => {
  const ai = {
    selection: { executionPreference: 'server' }, profiles: [], modelsByProfileId: {}, presetsByProviderId: {},
    generationOverrides: {}, overlayState: 'ready', profilesState: 'ready', presetSecretStatus: {},
  };
  const cloud = { bootstrapped: true, verification: 'idle', authFlow: { kind: 'idle' } };
  const prepared = { location: 'server', providerTarget: { kind: 'system' }, profile: null, modelId: 'default' };
  const store = {
    getSnapshot: () => ai, cancelPreparingGeneration: vi.fn(),
    withPreparedGeneration: vi.fn(async (run: (target: typeof prepared) => Promise<unknown>) => { await run(prepared); }),
  };
  return { fetchPublicCardById: vi.fn(), picker: null as CardLibraryModalProps | null, ai, cloud, store, prepared,
    cloudStore: { getSnapshot: () => cloud, getCredentialEpoch: vi.fn(() => 1) }, invoke: vi.fn() };
});
vi.mock('@tauri-apps/api/core', () => ({ invoke: boundary.invoke }));
vi.mock('../src/platform/card-library-host', () => ({ useDesktopCardLibraryHost: () => ({ online: { fetchPublicCardById: boundary.fetchPublicCardById } }) }));
vi.mock('../src/features/ai-config/use-desktop-ai-config', () => ({ useDesktopAiConfig: () => ({ state: boundary.ai, store: boundary.store }) }));
vi.mock('../src/features/ai-config/desktop-ai-provider-panel', () => ({ DesktopAiProviderPanel: () => null }));
vi.mock('../src/features/account/use-desktop-cloud-session', () => ({ useDesktopCloudSession: () => ({ state: boundary.cloud, store: boundary.cloudStore }) }));
vi.mock('@mahoshojo/ui-web/card-library', async original => ({
  ...await original<object>(), CardLibraryModal: (props: CardLibraryModalProps) => { boundary.picker = props; return null; },
}));

let root: Root;
let container: HTMLDivElement;
let readRandom: RandomCharacterReader;
const register = vi.fn<(value: RpgProvider | null) => void>();
const current = () => register.mock.calls.at(-1)![0]!;
const source = { name: '雪', text: '冰盾' };
const render = async (showAvailability = false) => {
  await act(async () => root.render(<>
    <RpgSourcePanel onProvider={register} showAvailability={showAvailability} />
    <RpgLibrary modal={{ isOpen: true, initialTab: 'local', selectedType: 'character', onClose: vi.fn() }}>
      {reader => { readRandom = reader; return null; }}
    </RpgLibrary>
  </>));
};
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  localStorage.clear();
  vi.clearAllMocks();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  expect(register.mock.calls.at(-1)?.[0]).toBeNull();
  container.remove();
});

describe('Desktop 历练角色来源', () => {
  it('离线卡库不触发 IPC，随机角色经固定公开路由重新读取且仅交付原文', async () => {
    await render();
    const provider = current();
    expect(provider.label).toContain('站方');
    expect(provider.hosted).toBe(true);
    expect(boundary.picker).toMatchObject({ isOpen: true, initialTab: 'local', selectedType: 'character' });
    expect(boundary.invoke).not.toHaveBeenCalled();
    const raw = { name: '雪', userAnswers: { 能力体系: { 技能: '冰盾' } } };
    const card = { id: 'snow', type: 'character', is_public: 1, review_status: 'approved', updated_at: 'v1' };
    boundary.invoke.mockResolvedValueOnce({ status: 200, body: { success: true, card } });
    boundary.fetchPublicCardById.mockResolvedValueOnce({ ok: true, data: { success: true, card: { ...card, data: JSON.stringify(raw), user_id: 812 } } });
    const signal = new AbortController().signal;
    await expect(readRandom(signal)).resolves.toEqual(raw);
    expect(boundary.invoke).toHaveBeenCalledOnce();
    expect(boundary.invoke).toHaveBeenCalledWith('cloud_card_library_request',
      { request: { routeId: 'random-public-card.query', query: { type: 'character' } } });
    expect(boundary.fetchPublicCardById).toHaveBeenCalledWith('snow', signal);
    expect(boundary.store.withPreparedGeneration).not.toHaveBeenCalled();
  });
  it('账号变化或用户取消会拦截准备中的请求', async () => {
    await render();
    boundary.cloudStore.getCredentialEpoch.mockReturnValueOnce(1).mockReturnValueOnce(2);
    await expect(current().generate(source, new AbortController().signal)).rejects.toThrow('账号');
    const controller = new AbortController();
    boundary.store.withPreparedGeneration.mockImplementationOnce(async run => {
      controller.abort();
      await run(boundary.prepared);
    });
    await expect(current().generate(source, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(boundary.store.cancelPreparingGeneration).toHaveBeenCalledOnce();
    expect(boundary.invoke).not.toHaveBeenCalled();
  });
  it('成功后按模型通道进入冷却，未重复提交', async () => {
    const draft = { style: 'weave', growth: 'balanced', trait: '守', caution: '', skills: [] };
    boundary.invoke.mockResolvedValueOnce({ status: 200, body: { draft } });
    await render();
    await act(async () => { expect(await current().generate(source, new AbortController().signal)).toEqual(draft); });
    expect(current().unavailable).toContain('冷却');
    expect(boundary.invoke).toHaveBeenCalledOnce();
  });
});
