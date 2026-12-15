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
      onChange={onChange} thinkingSupport="supported" thinkingEfforts={['high', 'low']} canDisableThinking={false} />);
    await act(async () => render());
    expect(container.querySelector('[aria-expanded=false]')).not.toBeNull();
    const slider = container.querySelector<HTMLInputElement>('input[type=range]')!;
    expect(slider.max).toBe('1');
    expect(slider.getAttribute('aria-valuetext')).toBe('跟随默认');
    expect(container.textContent).not.toContain('最大');
    expect(container.querySelector('button[aria-pressed]')!.textContent).toBe('低');
    await act(async () => { slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })); });
    expect(onChange).toHaveBeenLastCalledWith({ maxOutputTokens: 16384, thinking: { mode: 'enabled', effort: 'high' } });
    await act(async () => render('high'));
    expect(slider.value).toBe('1');
    expect(slider.getAttribute('aria-valuetext')).toBe('高');
    await act(async () => [...container.querySelectorAll('button')].find(el => el.textContent === '跟随默认')!.click());
    expect(onChange).toHaveBeenLastCalledWith({ maxOutputTokens: 16384 });
  });

  it('支持关闭时独立提供无，按能力映射强度，切换到单档后不显示滑块', async () => {
    const onChange = vi.fn();
    const render = (binary = false) => root.render(<AdvancedGenerationSettings
      onChange={onChange} thinkingSupport="supported" thinkingEfforts={binary ? ['high'] : ['minimal', 'high', 'max']} />);
    await act(async () => render());
    const slider = container.querySelector<HTMLInputElement>('input[type=range]')!;
    expect(slider.max).toBe('3');
    expect(onChange).not.toHaveBeenCalled();
    await act(async () => { slider.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 })); });
    expect(onChange).toHaveBeenLastCalledWith({ thinking: { mode: 'disabled' } });
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(slider, '3');
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(onChange).toHaveBeenLastCalledWith({ thinking: { mode: 'enabled', effort: 'max' } });
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-pressed]')!.click());
    expect(onChange).toHaveBeenLastCalledWith({ thinking: { mode: 'disabled' } });
    await act(async () => render(true));
    expect(container.querySelector('input[type=range]')).toBeNull();
    expect([...container.querySelectorAll<HTMLInputElement>('input[type=radio]')].map(input => input.value))
      .toEqual(['default', 'disabled', 'high']);
  });

  it('仅展示订阅返回的档位，不提供空档开启、温度或输出覆盖', async () => {
    const onChange = vi.fn();
    await act(async () => root.render(<AdvancedGenerationSettings thinkingOnly
      thinkingSupport="supported" thinkingEfforts={[]} canDisableThinking onChange={onChange} />));
    expect(container.textContent).not.toContain('高级生成设置');
    const choices = [...container.querySelectorAll<HTMLInputElement>('input[type=radio]')];
    expect(choices.map(item => item.value)).toEqual(['default', 'disabled']);
    await act(async () => choices[1]!.click());
    expect(onChange).toHaveBeenCalledWith({ thinking: { mode: 'disabled' } });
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
