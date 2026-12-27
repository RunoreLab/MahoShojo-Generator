// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { LocalImagesHost } from '@mahoshojo/ui-web/local-images';
import { DesktopRpg } from '../src/app/rpg-page';

const native = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke: native.invoke }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ onCloseRequested: native.listen }) }));
vi.mock('@tanstack/react-router', () => ({ useBlocker: vi.fn() }));

let images: LocalImagesHost;
vi.mock('@mahoshojo/ui-web/rpg', async original => ({
  ...await original<typeof import('@mahoshojo/ui-web/rpg')>(),
  RpgArtProvider({ host }: { host: LocalImagesHost }) { images = host; return null; },
}));

it('桌面手牌并发读取时保护窗口关闭，逐个释放成功与失败的图片 IPC 请求', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const root = createRoot(document.createElement('div'));
  let close!: (event: { preventDefault: () => void }) => void;
  const stop = vi.fn();
  const confirm = vi.spyOn(window, 'confirm');
  native.listen.mockImplementation(async handler => { close = handler; return vi.fn(); });
  let finish!: () => void;
  let fail!: () => void;
  native.invoke.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ items: [], nextCursor: null }); }))
    .mockImplementationOnce(() => new Promise((_, reject) => { fail = () => reject(new Error('ipc')); }));
  try {
    await act(async () => root.render(<DesktopRpg />));
    const query = () => images.store.list({ view: 'active', cursor: null, limit: 1 });
    const first = query(), second = query();
    expect(native.invoke).toHaveBeenCalledTimes(2);
    act(() => close({ preventDefault: stop }));
    expect(stop).toHaveBeenCalledTimes(1);
    finish(); await first;
    act(() => close({ preventDefault: stop }));
    expect(stop).toHaveBeenCalledTimes(2);
    fail(); await expect(second).rejects.toThrow();
    act(() => close({ preventDefault: stop }));
    expect(stop).toHaveBeenCalledTimes(2);
    expect(confirm).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    confirm.mockRestore();
    vi.unstubAllGlobals();
  }
});
