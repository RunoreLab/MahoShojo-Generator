// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RandomCharacterReader, RpgProvider } from '@mahoshojo/ui-web/rpg/ports';
import type { BattleDataModalProps } from '@/components/BattleDataModal';
import { AI_PROVIDER_SYNC_EVENT } from '@mahoshojo/ui-web/ai-provider';
import { writeCooldownSnapshot } from '@/lib/cooldown';
import { RpgLibrary, RpgSourcePanel } from '@/components/rpg/RpgSourcePanel';

const boundary = vi.hoisted(() => ({ picker: null as BattleDataModalProps | null }));
vi.mock('@/components/BattleDataModal', () => ({ default: (props: BattleDataModalProps) => { boundary.picker = props; return null; } }));

let root: Root;
let container: HTMLDivElement;
const fetcher = vi.fn(async () => Response.json({ entries: [] }));
let readRandom: RandomCharacterReader;
const register = vi.fn<(value: RpgProvider | null) => void>();
const current = () => register.mock.calls.at(-1)![0]!;
const render = async (showAvailability = false) => {
  await act(async () => root.render(<>
    <RpgSourcePanel onProvider={register} showAvailability={showAvailability} />
    <RpgLibrary modal={{ isOpen: true, initialTab: 'local', selectedType: 'character', onClose: vi.fn() }}>
      {reader => { readRandom = reader; return null; }}
    </RpgLibrary>
  </>));
};
beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('fetch', fetcher);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  expect(register.mock.calls.at(-1)?.[0]).toBeNull();
  container.remove();
  vi.unstubAllGlobals();
});

describe('Web 历练角色来源', () => {
  it('本机卡库不查询模型或触发生成，重复渲染保留调用器，随机角色只交付原文', async () => {
    await render();
    const provider = current();
    expect(provider.label).toContain('站方');
    expect(provider.hosted).toBe(true);
    expect(provider.unavailable).toBeUndefined();
    await render();
    expect(current()).toBe(provider);
    expect(boundary.picker).toMatchObject({ isOpen: true, initialTab: 'local', selectedType: 'character' });
    expect(fetcher).not.toHaveBeenCalled();
    const raw = { name: '雪', userAnswers: { 能力体系: { 技能: '冰盾' } } };
    const card = { type: 'character', is_public: 1, review_status: 'approved', user_id: 812, data: JSON.stringify(raw) };
    fetcher.mockResolvedValueOnce(Response.json({ success: true, card }));
    const controller = new AbortController();
    await expect(readRandom(controller.signal)).resolves.toEqual(raw);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledWith('/api/random-public-card?type=character', { signal: controller.signal });
    fetcher.mockResolvedValueOnce(Response.json({ success: true, card: { ...card, is_public: 0 } }));
    await expect(readRandom(controller.signal)).rejects.toThrow('公开角色');
  });
  it('展开配置后才查可用性，复用竞技场冷却；缺失自备密钥时不会改用站方', async () => {
    writeCooldownSnapshot('generateBattleCooldown:system', Date.now() + 40_000);
    await render();
    expect(current().unavailable).toContain('冷却');
    expect(fetcher).not.toHaveBeenCalled();
    await render(true);
    expect(fetcher).toHaveBeenCalledWith('/api/ai/channel-availability');
    await act(async () => window.dispatchEvent(new CustomEvent(AI_PROVIDER_SYNC_EVENT,
      { detail: { providerId: 'deepseek', apiKey: '' } })));
    expect(current().unavailable).toContain('API Key');
    expect(fetcher).toHaveBeenCalledOnce();
  });
});
