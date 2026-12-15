import { useId, useMemo, useState } from 'react';

import {
  MAX_CUSTOM_PROVIDER_OUTPUT_TOKENS,
  THINKING_EFFORT_LABELS,
  type ThinkingEffort,
  type UserGenerationOverrides,
  type UserThinkingOverride,
} from '@mahoshojo/ai-core/generation-settings';

// 只有明确可比较的档位进入刻度。跟随默认、未知变体不代表某种强度。
const EFFORT_SCALE: readonly ThinkingEffort[] = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
type ThinkingOption = { label: string; choice: UserThinkingOverride };
type ThinkingSupport = 'supported' | 'unsupported' | 'unknown';

export interface AdvancedGenerationSettingsProps {
  value?: UserGenerationOverrides;
  onChange: (value: UserGenerationOverrides | undefined) => void;
  /** 当前模型 temperature 支持状态。 */
  temperatureSupported?: boolean;
  /** 宿主协议明确禁用温度控件，不丢弃已保存的偏好；默认保留旧模型提示行为。 */
  temperatureDisabled?: boolean;
  temperatureHint?: string;
  maxOutputTokensHint?: string;
  thinkingHint?: string;
  /** 只接受目录声明的推理档位，隐藏温度、输出长度和无档位的开启选项。 */
  thinkingOnly?: boolean;
  /** 当前模型 temperature 上限（由 capability 决定，未提供则不限制）。 */
  temperatureMax?: number;
  /** 当前模型 maxOutputTokens 上限（由 capability 决定，未提供则用全局上限）。 */
  maxOutputTokensMax?: number;
  /** 当前模型 thinking 支持状态。 */
  thinkingSupport?: ThinkingSupport;
  /** 当前模型可用的 thinking 档位（未提供则只支持开关）。 */
  thinkingEfforts?: ThinkingEffort[];
  /** 当前模型是否支持显式关闭 thinking。 */
  canDisableThinking?: boolean;
}

export const AdvancedGenerationSettings = ({
  value,
  onChange,
  temperatureSupported = true,
  temperatureDisabled = false,
  temperatureHint,
  maxOutputTokensHint,
  thinkingHint,
  thinkingOnly = false,
  temperatureMax,
  maxOutputTokensMax,
  thinkingSupport = 'unknown',
  thinkingEfforts,
  canDisableThinking = true,
}: AdvancedGenerationSettingsProps) => {
  const [isOpen, setIsOpen] = useState(false);
  const [numericInputRevision, setNumericInputRevision] = useState(0);

  // <input type="number"> 对极端指数等 bad input 可能保留浏览器内部草稿；
  // 此时业务状态已经回到 undefined，再次 setState(undefined) 不一定触发重渲染，
  // 导致“恢复默认设置”看起来没有反应。递增 revision 可强制重建输入区域并清掉该草稿。
  const resetNumericInputDrafts = () => {
    setNumericInputRevision((revision) => revision + 1);
  };

  const efforts = thinkingEfforts ?? [];
  const thinkingGroup = useId();
  const maxOutputTokens = value?.maxOutputTokens;
  const temperature = value?.temperature;
  const effectiveMaxOutputTokensMax = Math.min(
    maxOutputTokensMax ?? MAX_CUSTOM_PROVIDER_OUTPUT_TOKENS,
    MAX_CUSTOM_PROVIDER_OUTPUT_TOKENS,
  );
  const thinking = value?.thinking;
  const rawThinkingMode = thinking?.mode ?? 'default';
  // 兼容旧 localStorage：若旧版本保存了 disabled，但能力表确认不可关闭，UI 回退为“默认”。
  const thinkingMode = rawThinkingMode === 'disabled' && !canDisableThinking
    ? 'default'
    : rawThinkingMode;
  const storedEffort = thinking?.mode === 'enabled' ? thinking.effort : undefined;
  const activeEffort = storedEffort && efforts.includes(storedEffort) ? storedEffort : undefined;
  const ordered = EFFORT_SCALE.filter(effort => efforts.includes(effort));
  const hasScale = ordered.length >= 2;
  const scale: ThinkingOption[] = hasScale ? [
    ...(canDisableThinking ? [{ label: '无', choice: { mode: 'disabled' as const } }] : []),
    ...ordered.map(effort => ({
      label: THINKING_EFFORT_LABELS[effort] ?? effort, choice: { mode: 'enabled' as const, effort },
    })),
  ] : [];
  const selectedIndex = scale.findIndex(({ choice }) =>
    choice.mode === thinkingMode && (choice.mode !== 'enabled' || choice.effort === activeEffort));
  const thinkingOptions: ThinkingOption[] = [
    { label: '跟随默认', choice: { mode: 'default' } },
    ...(!hasScale && canDisableThinking ? [{ label: '关闭', choice: { mode: 'disabled' as const } }] : []),
    // 旧配置中未指定档位的开启状态，不应误标成某个具体强度。
    ...(!thinkingOnly && (!efforts.length || (thinkingMode === 'enabled' && !activeEffort))
      ? [{ label: '开启', choice: { mode: 'enabled' as const } }] : []),
    ...efforts.filter(effort => !hasScale || !ordered.includes(effort)).map(effort => ({
      label: THINKING_EFFORT_LABELS[effort] ?? effort, choice: { mode: 'enabled' as const, effort },
    })),
  ];

  const modifiedCount = useMemo(() => {
    let count = 0;
    if (typeof maxOutputTokens === 'number') count++;
    if (typeof temperature === 'number') count++;
    if (
      thinking &&
      thinking.mode !== 'default' &&
      !(thinking.mode === 'disabled' && !canDisableThinking)
    ) count++;
    return count;
  }, [maxOutputTokens, temperature, thinking, canDisableThinking]);

  /** 直接构造最终对象并向外发送（不再合并旧 value，避免“删除字段又被合回”）。 */
  const emit = (next: UserGenerationOverrides) => {
    if (typeof next.maxOutputTokens !== 'number' && typeof next.temperature !== 'number' && !next.thinking) {
      onChange(undefined);
      return;
    }
    onChange(next);
  };

  const updateMaxOutputTokens = (next: number | undefined) => {
    emit({ ...(value ?? {}), maxOutputTokens: next });
  };

  const updateTemperature = (next: number | undefined) => {
    emit({ ...(value ?? {}), temperature: next });
  };

  const updateThinking = (next: UserThinkingOverride) => {
    const rest = { ...(value ?? {}) };
    if (next.mode === 'default') {
      delete rest.thinking;
    } else {
      rest.thinking = next;
    }
    emit(rest);
  };

  const selectStep = (index: number) => {
    const step = scale[index];
    if (step && selectedIndex !== index) updateThinking(step.choice);
  };
  const currentLabel = scale[selectedIndex]?.label ?? (thinkingMode === 'enabled'
    ? activeEffort ?? '已开启，强度未指定'
    : '跟随默认');

  const handleReset = () => {
    resetNumericInputDrafts();
    onChange(undefined);
  };

  const thinkingUncontrollable = thinkingSupport === 'unsupported' || thinkingSupport === 'unknown';

  return (
    <div className="mt-3">
      <fieldset className="mb-2 min-w-0">
        <legend className="battle-lite-muted-text mb-1 text-xs font-semibold">
          {thinkingUncontrollable || !efforts.length ? '推理模式' : '推理强度'}
        </legend>
        {thinkingUncontrollable ? (
          <p className="battle-lite-subtle-text text-xs">
            {thinkingHint ?? (thinkingSupport === 'unsupported'
              ? '当前模型不支持自定义推理设置。'
              : '当前模型的推理能力尚未确认，使用模型默认设置。')}
          </p>
        ) : (
          <>
            {hasScale && (
              <div className="mb-1">
                <div className="battle-lite-muted-text flex items-center justify-between text-sm">
                  <span>当前设置</span>
                  <strong>{currentLabel}</strong>
                </div>
                <input type="range" min={0} max={scale.length - 1} step={1}
                  aria-label="推理强度" aria-valuetext={currentLabel}
                  value={Math.max(0, selectedIndex)}
                  className={`block h-8 w-full cursor-pointer accent-(--app-accent) ${selectedIndex < 0
                    ? '[&::-webkit-slider-thumb]:opacity-0 [&::-moz-range-thumb]:opacity-0' : ''}`}
                  onChange={event => selectStep(event.currentTarget.valueAsNumber)}
                  onPointerUp={event => {
                    // 未选择强度时，点第一档可能不会触发原生 change。
                    if (selectedIndex < 0 && event.button === 0) selectStep(event.currentTarget.valueAsNumber);
                  }}
                  onKeyDown={event => {
                    if (selectedIndex >= 0 || event.altKey || event.ctrlKey || event.metaKey) return;
                    if (!['Home', 'End', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'ArrowRight'].includes(event.key)) return;
                    event.preventDefault();
                    selectStep(event.key === 'End' ? scale.length - 1 : 0);
                  }}
                />
                <div className="flex justify-between">
                  {scale.map(({ label, choice }, index) => (
                    <button type="button" key={choice.mode === 'enabled' ? choice.effort : choice.mode}
                      aria-pressed={selectedIndex === index} onClick={() => selectStep(index)}
                      className="battle-lite-muted-text min-h-8 min-w-8 rounded-md text-xs hover:underline aria-pressed:bg-current/5 aria-pressed:font-semibold">
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              {thinkingOptions.map(({ label, choice }) => {
                const effort = choice.mode === 'enabled' ? choice.effort : undefined;
                const selected = thinkingMode === choice.mode && activeEffort === effort;
                if (hasScale) {
                  return (
                    <button key={effort ?? choice.mode} type="button" aria-pressed={selected}
                      className="rounded-lg border border-(--app-border) px-2 py-1 text-sm aria-pressed:border-(--app-accent) aria-pressed:bg-current/5"
                      onClick={() => updateThinking(choice)}>{label}</button>
                  );
                }
                return (
                  <label key={effort ?? choice.mode}
                    className={`flex cursor-pointer items-center gap-1 rounded-lg border px-2 py-1 text-sm ${selected
                      ? 'border-(--app-accent) bg-current/5' : 'border-(--app-border)'}`}>
                    <input type="radio" aria-label={label} className="h-4 w-4" name={thinkingGroup}
                      value={effort ?? choice.mode} checked={selected} onChange={() => updateThinking(choice)} />
                    <span>{label}</span>
                  </label>
                );
              })}
            </div>
            <p className="battle-lite-subtle-text mt-1 text-xs">
              {!canDisableThinking && '当前模型不支持关闭推理。'}
              {efforts.length ? '选择具体强度即可开启推理。' : ''}
              {(!thinkingOnly || efforts.length > 0) && '开启推理可能增加生成时间和用量。'}
            </p>
          </>
        )}
      </fieldset>
      {!thinkingOnly && <button
        type="button"
        aria-expanded={isOpen}
        onClick={() => setIsOpen((prev) => !prev)}
        className="battle-lite-muted-text flex items-center gap-1 text-sm font-semibold hover:underline"
      >
        <span>{isOpen ? '▼' : '▶'}</span>
        <span>
          高级生成设置
          {modifiedCount > 0 ? ` (${modifiedCount}项已修改)` : ''}
        </span>
      </button>}

      {!thinkingOnly && isOpen && (
        <div
          key={numericInputRevision}
          className="mt-2 space-y-3 text-sm"
        >
          {/* 最大输出 Tokens */}
          <div>
            <label htmlFor={thinkingGroup + "-tokens"} className="battle-lite-muted-text mb-1 block text-xs font-semibold">
              最大输出 Tokens
            </label>
            <input
              id={thinkingGroup + "-tokens"} aria-label="最大输出 Tokens"
              className="input-field font-mono"
              type="number"
              min={1}
              max={effectiveMaxOutputTokensMax}
              step={1}
              placeholder="自动"
              value={typeof maxOutputTokens === 'number' ? String(maxOutputTokens) : ''}
              inputMode="numeric"
              onChange={(event) => {
                const raw = event.target.value.trim();
                if (!raw) {
                  updateMaxOutputTokens(undefined);
                  return;
                }
                const parsed = Number(raw);
                if (!Number.isFinite(parsed) || parsed < 1) {
                  resetNumericInputDrafts();
                  updateMaxOutputTokens(undefined);
                  return;
                }
                const bounded = Math.min(Math.floor(parsed), effectiveMaxOutputTokensMax);
                updateMaxOutputTokens(bounded);
              }}
            />
            <p className="battle-lite-subtle-text mt-1 text-xs">
              {maxOutputTokensHint ?? '留空时按当前任务和模型自动设置。'}
              {typeof maxOutputTokensMax === 'number' && `当前模型上限 ${maxOutputTokensMax}。`}
            </p>
          </div>

          {/* Temperature */}
          <div>
            <label htmlFor={thinkingGroup + "-temperature"} className="battle-lite-muted-text mb-1 block text-xs font-semibold">
              Temperature
            </label>
            <input
              id={thinkingGroup + "-temperature"} aria-label="Temperature"
              className="input-field font-mono"
              type="number"
              min={0}
              max={temperatureMax}
              step={0.1}
              placeholder="自动"
              value={typeof temperature === 'number' ? String(temperature) : ''}
              inputMode="decimal"
              disabled={temperatureDisabled}
              onChange={(event) => {
                const raw = event.target.value.trim();
                if (!raw) {
                  updateTemperature(undefined);
                  return;
                }
                const parsed = Number(raw);
                if (!Number.isFinite(parsed)) {
                  resetNumericInputDrafts();
                  updateTemperature(undefined);
                  return;
                }
                let bounded = Math.max(0, parsed);
                if (typeof temperatureMax === 'number') {
                  bounded = Math.min(bounded, temperatureMax);
                }
                updateTemperature(bounded);
              }}
            />
            <p className="battle-lite-subtle-text mt-1 text-xs">
              {temperatureHint ?? <>留空则使用模型 / 供应商默认。
                {!temperatureSupported && ' 当前模型可能不支持 temperature，超出的设置会被忽略。'}</>}
            </p>
          </div>

          <hr className="border-t border-current/10" />

          <button
            type="button"
            onClick={handleReset}
            className="battle-lite-subtle-text w-full rounded-lg border border-current/20 px-3 py-2 text-xs font-semibold hover:bg-current/5"
          >
            恢复默认设置
          </button>
        </div>
      )}
    </div>
  );
};
