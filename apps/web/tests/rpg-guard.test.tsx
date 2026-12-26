// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { WebRpg } from '@/components/rpg/WebRpg';
import type { RpgPageProps } from '@mahoshojo/ui-web/rpg';

vi.mock('@mahoshojo/ui-web/rpg', async (original) => ({
  ...await original<typeof import('@mahoshojo/ui-web/rpg')>(),
  RpgPage({ protection }: RpgPageProps) {
    return <button type="button" onClick={() => { protection.current.generating = true; }}>测试生成</button>;
  },
}));

it('Web 历练在可取消的跨页面后退时保护生成中请求，保留页内锚点与浏览器默认行为', () => {
  const navigation = new EventTarget();
  vi.stubGlobal('navigation', navigation);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  function traverse(url: string, cancelable = true) {
    const event = Object.assign(new Event('navigate', { cancelable }), {
      navigationType: 'traverse', destination: { url, sameDocument: true },
    });
    navigation.dispatchEvent(event);
    return event.defaultPrevented;
  }
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    act(() => root.render(<WebRpg />));
    expect(traverse('/battle')).toBe(false);
    act(() => host.querySelector('button')!.click());
    expect(traverse('/battle')).toBe(true);
    expect(traverse(location.href + '#card')).toBe(false);
    expect(traverse('/battle', false)).toBe(false);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
  expect(traverse('/battle')).toBe(false);
});
