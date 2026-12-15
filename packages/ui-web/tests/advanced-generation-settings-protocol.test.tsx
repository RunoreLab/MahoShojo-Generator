// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdvancedGenerationSettings } from '../src/ai-provider/advanced-generation-settings';

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); });

describe('AdvancedGenerationSettings explicit protocol limits', () => {
  it.each([false, true])('keeps the legacy model warning editable unless the host explicitly disables temperature: %s', async disabled => {
    const onChange = vi.fn();
    const value = { temperature: 0.8, maxOutputTokens: 6000, thinking: { mode: 'enabled' as const, effort: 'high' as const } };
    await act(async () => root.render(<AdvancedGenerationSettings value={value} onChange={onChange}
      temperatureSupported={false} temperatureDisabled={disabled} thinkingSupport="unsupported"
      {...(disabled ? { temperatureHint: '本协议温度不生效', maxOutputTokensHint: '本客户端默认 4096', thinkingHint: '本协议推理设置不生效' } : {})} />));
    await act(async () => container.querySelector('button')!.click());
    const [maxTokens, temperature] = [...container.querySelectorAll<HTMLInputElement>('input[type="number"]')];
    expect(temperature!.disabled).toBe(disabled);
    expect(temperature!.value).toBe('0.8');
    expect(maxTokens!.disabled).toBe(false);
    expect(container.textContent).toContain(disabled ? '本协议温度不生效' : '当前模型可能不支持 temperature');
    expect(container.textContent).toContain(disabled ? '本客户端默认 4096' : '留空时按当前任务和模型自动设置');
    expect(container.textContent).toContain(disabled ? '本协议推理设置不生效' : '当前模型不支持自定义推理设置');
    expect(container.querySelector('input[type="radio"]')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(maxTokens, '7000');
      maxTokens!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(onChange).toHaveBeenLastCalledWith({ ...value, maxOutputTokens: 7000 });
  });
});


describe('模型旁的推理选项', () => {
  it('无需展开高级设置，仅提供允许的档位，切回默认保留其他设置', async () => {
    const onChange = vi.fn();
    const render = (effort?: 'high') => root.render(<AdvancedGenerationSettings
      value={{ maxOutputTokens: 16384, ...(effort ? { thinking: { mode: 'enabled' as const, effort } } : {}) }}
      onChange={onChange} thinkingSupport="supported" thinkingEfforts={['low', 'high']} canDisableThinking={false} />);
    await act(async () => render());
    expect(container.querySelector('button')!.getAttribute('aria-expanded')).toBe('false');
    const radios = [...container.querySelectorAll<HTMLInputElement>('input[type=radio]')];
    expect(radios.map(input => input.value)).toEqual(['default', 'low', 'high']);
    await act(async () => radios[2]!.click());
    expect(onChange).toHaveBeenLastCalledWith({ maxOutputTokens: 16384, thinking: { mode: 'enabled', effort: 'high' } });
    await act(async () => render('high'));
    expect(radios[2]!.checked).toBe(true);
    await act(async () => radios[0]!.click());
    expect(onChange).toHaveBeenLastCalledWith({ maxOutputTokens: 16384 });
  });

  it('仅支持开关时不发送强度，同一页面的多个模型独立选择', async () => {
    const onChange = vi.fn();
    function Toggle() {
      const [value, setValue] = useState<Parameters<typeof AdvancedGenerationSettings>[0]['value']>();
      return <AdvancedGenerationSettings value={value} onChange={next => { setValue(next); onChange(next); }}
        thinkingSupport="supported" />;
    }
    await act(async () => root.render(<><Toggle /><Toggle /></>));
    const radios = [...container.querySelectorAll<HTMLInputElement>('input[type=radio]')];
    expect(radios.slice(0, 3).map(input => input.value)).toEqual(['default', 'disabled', 'enabled']);
    await act(async () => radios[2]!.click());
    expect(onChange).toHaveBeenLastCalledWith({ thinking: { mode: 'enabled' } });
    expect(radios[3]!.checked).toBe(true);
    await act(async () => radios[1]!.click());
    expect(onChange).toHaveBeenLastCalledWith({ thinking: { mode: 'disabled' } });
    await act(async () => radios[0]!.click());
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });
});
