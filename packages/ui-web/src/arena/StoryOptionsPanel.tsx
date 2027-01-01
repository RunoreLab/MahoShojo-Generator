'use client';

import { useEffect, useState, type ReactNode } from 'react';

import { MAX_GLOBAL_GUIDANCE_LENGTH } from '@mahoshojo/contracts/arena-capabilities';
import { hasCustomStoryLength, normalizeCustomStoryLength } from '@mahoshojo/domain/story-length';

export type StoryLengthOption = 'default' | 'short' | 'standard' | 'detailed' | 'long';

export type LanguageOption = {
  code: string;
  name: string;
};

type Props = {
  idPrefix?: string;
  isGenerating: boolean;
  enableUserGuidance: boolean;
  languages?: LanguageOption[];
  allowEmptyLanguage?: boolean;
  showStoryLength?: boolean;
  showLanguage?: boolean;

  userGuidance: string;
  onUserGuidanceChange: (value: string) => void;
  afterUserGuidance?: ReactNode;

  storyLength: StoryLengthOption;
  onStoryLengthChange: (value: StoryLengthOption) => void;
  customStoryLength?: string;
  onCustomStoryLengthChange?: (value: string) => void;

  selectedLanguage: string;
  onSelectedLanguageChange: (value: string) => void;
};

export function StoryGuidanceField({
  id, ariaLabel, name = 'arena_story_guidance', isGenerating, userGuidance, onUserGuidanceChange,
}: Pick<Props, 'isGenerating' | 'userGuidance' | 'onUserGuidanceChange'> & {
  id: string;
  ariaLabel?: string;
  name?: string;
}) {
  const countId = id + '-count';
  const [pasteOverflow, setPasteOverflow] = useState(0);
  const nearLimit = userGuidance.length >= MAX_GLOBAL_GUIDANCE_LENGTH * 0.9;
  const changeGuidance = (value: string) => {
    setPasteOverflow(0);
    onUserGuidanceChange(value);
  };
  return (
    <>
      <textarea
        id={id}
        aria-label={ariaLabel}
        aria-describedby={countId}
        name={name}
        rows={3}
        className="input-field block field-sizing-content min-h-24 max-h-72 resize-y"
        placeholder="描述你希望发生的剧情、人物互动或叙事风格……"
        maxLength={MAX_GLOBAL_GUIDANCE_LENGTH}
        autoComplete="new-password"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        data-form-type="other"
        data-lpignore="true"
        data-1p-ignore="true"
        data-bwignore="true"
        disabled={isGenerating}
        value={userGuidance}
        onChange={(e) => changeGuidance(e.target.value)}
        onPaste={(e) => {
          const { value, selectionStart, selectionEnd } = e.currentTarget;
          const pasted = e.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n');
          const length = value.length - (selectionEnd - selectionStart) + pasted.length;
          if (length > MAX_GLOBAL_GUIDANCE_LENGTH) {
            e.preventDefault();
            setPasteOverflow(length - MAX_GLOBAL_GUIDANCE_LENGTH);
          } else {
            setPasteOverflow(0);
          }
        }}
      />
      <div className="mt-1 flex flex-wrap items-center justify-end gap-2 text-xs">
        <span
          id={countId}
          className={nearLimit ? 'battle-lite-strong-text font-semibold' : 'battle-lite-subtle-text'}
        >
          {userGuidance.length} / {MAX_GLOBAL_GUIDANCE_LENGTH} 字
          {nearLimit && (userGuidance.length >= MAX_GLOBAL_GUIDANCE_LENGTH ? '（已达上限）' : '（接近上限）')}
        </span>
        {userGuidance ? (
          <button
            type="button"
            className="battle-lite-tonal-button rounded px-3 py-2 text-xs font-semibold disabled:opacity-50"
            onClick={() => changeGuidance('')}
            disabled={isGenerating}
          >
            清空
          </button>
        ) : null}
      </div>
      {pasteOverflow > 0 && (
        <p role="alert" className="battle-lite-strong-text mt-1 text-xs">
          未粘贴。内容超出上限 {pasteOverflow} 字，请精简后重试。
        </p>
      )}
    </>
  );
}

export function StoryOptionsPanel({
  idPrefix = '',
  isGenerating,
  enableUserGuidance,
  languages,
  allowEmptyLanguage = false,
  showStoryLength = true,
  showLanguage = true,
  userGuidance,
  onUserGuidanceChange,
  afterUserGuidance,
  storyLength,
  onStoryLengthChange,
  customStoryLength = '',
  onCustomStoryLengthChange = () => {},
  selectedLanguage,
  onSelectedLanguageChange,
}: Props) {
  const controlId = (id: string) => (idPrefix ? `${idPrefix}-${id}` : id);
  const storyOptions: { value: StoryLengthOption; label: string }[] = [
    { value: 'default', label: '默认' },
    { value: 'short', label: '简短(300+)' },
    { value: 'standard', label: '标准(600+)' },
    { value: 'detailed', label: '详细(1000+)' },
    { value: 'long', label: '长篇(2000+)' },
  ];

  const normalizedLanguages: LanguageOption[] = [
    ...(allowEmptyLanguage ? [{ code: '', name: '默认（不指定）' }] : []),
    ...(Array.isArray(languages) ? languages : []),
  ];
  const normalizedCustomStoryLength = normalizeCustomStoryLength(customStoryLength);
  const [isCustomStoryLengthMode, setIsCustomStoryLengthMode] = useState(() =>
    hasCustomStoryLength(customStoryLength),
  );

  useEffect(() => {
    if (normalizedCustomStoryLength) {
      setIsCustomStoryLengthMode(true);
    }
  }, [normalizedCustomStoryLength]);

  return (
    <>
      {enableUserGuidance && (
        <div className="input-group">
          <label htmlFor={controlId('arena-story-guidance')} className="input-label">
            故事方向引导 (可选)
          </label>
          {/* 诱饵字段：优先吸收部分浏览器/系统的账号自动填充，避免误填到业务输入框 */}
          <div className="sr-only" aria-hidden="true">
            <input type="text" name="username" autoComplete="username" tabIndex={-1} readOnly />
            <input type="password" name="password" autoComplete="current-password" tabIndex={-1} readOnly />
          </div>
          <StoryGuidanceField
            id={controlId('arena-story-guidance')}
            isGenerating={isGenerating}
            userGuidance={userGuidance}
            onUserGuidanceChange={onUserGuidanceChange}
          />
        </div>
      )}

      {afterUserGuidance}

      {showStoryLength ? (
        <div className="input-group">
          <label className="input-label">期望字数</label>
          <div className="flex flex-wrap gap-2">
            {storyOptions.map((option) => (
              <button
                key={option.value}
                onClick={() => {
                  setIsCustomStoryLengthMode(false);
                  if (normalizedCustomStoryLength) {
                    onCustomStoryLengthChange('');
                  }
                  onStoryLengthChange(option.value);
                }}
                disabled={isGenerating}
                className={`rounded-full px-3 py-1.5 text-xs font-semibold transition-colors ${
                  !isCustomStoryLengthMode && !normalizedCustomStoryLength && storyLength === option.value
                    ? 'battle-lite-chip-active'
                    : 'battle-lite-tonal-button'
                }`}
              >
                {option.label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setIsCustomStoryLengthMode(true)}
              disabled={isGenerating}
              className={`rounded-full px-3 py-1.5 text-xs font-semibold transition-colors ${
                isCustomStoryLengthMode || Boolean(normalizedCustomStoryLength)
                  ? 'battle-lite-chip-active'
                  : 'battle-lite-tonal-button'
              }`}
            >
              自定义
            </button>
          </div>
          {isCustomStoryLengthMode || normalizedCustomStoryLength ? (
            <div className="mt-3 space-y-1">
              <label htmlFor={controlId('custom-story-length')} className="input-label">
                自定义目标字数
              </label>
              <input
                id={controlId('custom-story-length')}
                name="custom_story_length"
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                className="input-field"
                placeholder="输入正整数，例如 1200"
                disabled={isGenerating}
                value={customStoryLength}
                onChange={(e) => onCustomStoryLengthChange(e.target.value.replace(/[^\d]/g, ''))}
              />
              <p className="battle-lite-subtle-text text-xs">
                自定义目标字数仅作参考，生成结果不会严格等于该数字。
              </p>
            </div>
          ) : null}
        </div>
      ) : null}

      {showLanguage ? (
        <div className="input-group">
          <label htmlFor={controlId('language-select')} className="input-label">
            <img src="/globe.svg" alt="Language" className="inline-block w-4 h-4 mr-2" />
            生成语言
          </label>
          <select
            id={controlId('language-select')}
            className="input-field"
            disabled={isGenerating}
            value={selectedLanguage}
            onChange={(e) => onSelectedLanguageChange(e.target.value)}
          >
            {normalizedLanguages.map((lang) => (
              <option key={lang.code || '__default__'} value={lang.code}>
                {lang.name}
              </option>
            ))}
          </select>
        </div>
      ) : null}
    </>
  );
}
