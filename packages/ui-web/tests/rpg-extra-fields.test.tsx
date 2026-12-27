// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ExtraFields } from '../src/rpg/ExtraFields';

it('自定义设定按筛选加入，不覆盖、剪断或重复追加，不可操作时保护资料', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  const lines = ['技能 · 雪落', '特性 · 飞行', '结界 · 霜迹'];
  const original = '已有'.repeat(2992);
  let current = original;
  function Review({ busy }: { busy: boolean }) {
    const [text, setText] = useState(original);
    return <ExtraFields fields={lines} recommendedCount={1} text={text} disabled={busy} onChange={(next) => { current = next; setText(next); }} />;
  }
  const buttons = () => [...host.querySelectorAll('button')];
  try {
    await act(async () => root.render(<Review busy />));
    expect(buttons().every((button) => button.disabled)).toBe(true);
    await act(async () => root.render(<Review busy={false} />));
    const input = host.querySelector('input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '飞行');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(buttons()).toHaveLength(2);
    await act(async () => buttons()[0].click());
    expect(current).toBe(original + '\n' + lines[1]);
    expect(buttons().every((button) => button.disabled)).toBe(true);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => buttons()[1].click());
    expect(current).toBe(original + '\n' + lines[1] + '\n' + lines[0]);
    expect(current.length).toBeLessThanOrEqual(6000);
    expect(host.textContent).toContain('空间不足');
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
