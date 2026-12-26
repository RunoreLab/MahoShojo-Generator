// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RpgProvider } from '@mahoshojo/ui-web/rpg/ports';
import type { BattleDataModalProps } from '@/components/BattleDataModal';
import { AI_PROVIDER_SYNC_EVENT } from '@mahoshojo/ui-web/ai-provider';
import { writeCooldownSnapshot } from '@/lib/cooldown';
import { RpgSourcePanel } from '@/components/rpg/RpgSourcePanel';

const boundary = vi.hoisted(() => ({ picker: null as BattleDataModalProps | null }));
vi.mock('@/components/BattleDataModal', () => ({ default: (props: BattleDataModalProps) => { boundary.picker = props; return null; } }));

let root: Root;
let container: HTMLDivElement;
const fetcher = vi.fn(async () => Response.json({ entries: [] }));
const select = vi.fn();
const register = vi.fn<(value: RpgProvider | null) => void>();
const current = () => register.mock.calls.at(-1)![0]!;
const render = async (busy = false) => {
  await act(async () => root.render(<RpgSourcePanel onSelectCard={select} onProvider={register} busy={busy} />));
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
  it('本地导入不查询模型或触发生成，重复渲染保留调用器，卡库只交付角色原文', async () => {
    await render();
    const provider = current();
    expect(provider.label).toContain('站方');
    expect(provider.hosted).toBe(true);
    expect(provider.unavailable).toBeUndefined();
    expect(fetcher).not.toHaveBeenCalled();
    await render();
    expect(current()).toBe(provider);
    await act(async () => container.querySelector('button')!.click());
    expect(boundary.picker).toMatchObject({ isOpen: true, initialTab: 'local', selectedType: 'character', allowDeckImport: false });
    const rawSourceData = { name: '雪', content: '冰盾' };
    boundary.picker!.onSelectCard!({ _cardId: 'private' }, { selectionId: 'local:1', storageLocation: 'local', rawSourceData });
    expect(select).toHaveBeenCalledWith(rawSourceData);
    expect(fetcher).not.toHaveBeenCalled();
    await render(true);
    expect(boundary.picker?.isOpen).toBe(false);
    expect(boundary.picker!.onSelectCard!({}, { selectionId: 'cloud:1', storageLocation: 'cloud', rawSourceData })).toBe(false);
    expect(select).toHaveBeenCalledOnce();
  });
  it('展开配置后才查可用性，复用竞技场冷却；缺失自备密钥时不会改用站方', async () => {
    writeCooldownSnapshot('generateBattleCooldown:system', Date.now() + 40_000);
    await render();
    expect(current().unavailable).toContain('冷却');
    const details = container.querySelector('details')!;
    await act(async () => {
      details.open = true;
      details.dispatchEvent(new Event('toggle'));
    });
    expect(fetcher).toHaveBeenCalledWith('/api/ai/channel-availability');
    await act(async () => window.dispatchEvent(new CustomEvent(AI_PROVIDER_SYNC_EVENT,
      { detail: { providerId: 'deepseek', apiKey: '' } })));
    expect(current().unavailable).toContain('API Key');
    expect(fetcher).toHaveBeenCalledOnce();
  });
});
