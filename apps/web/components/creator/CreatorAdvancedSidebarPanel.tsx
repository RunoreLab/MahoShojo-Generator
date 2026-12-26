import AiProviderSelector, { type UserAIProviderConfig } from '@/components/AiProviderSelector';
import { ProviderCooldownNotice } from '@/components/ai/ProviderCooldownNotice';
import {
  CREATOR_SUBPANEL_SURFACE_CLASS,
  joinCreatorClassNames,
} from '@mahoshojo/ui-web/creator';
import { GenerationModeSwitcher, type GenerationMode } from '@/components/shared/GenerationModeSwitcher';
import { TokenIndicator } from '@/components/shared/TokenIndicator';
import type { ProviderCooldownMode } from '@/lib/cooldown';
import { QuestionnaireLanguageSection } from '@mahoshojo/ui-web/details-controls';

type CreatorAdvancedSidebarPanelProps = {
  tokenEstimateText: string | null;
  selectedLanguage: string;
  languages: Array<{ code: string; name: string }>;
  showLanguageSection: boolean;
  onToggleLanguageSection: () => void;
  onChangeLanguage: (nextLanguage: string) => void;
  generationMode: GenerationMode;
  submitting: boolean;
  onChangeGenerationMode: (mode: GenerationMode) => void;
  generationHint: string;
  onConfigChange: (config: UserAIProviderConfig | null) => void;
  providerCooldownMode: ProviderCooldownMode;
  isCooldown: boolean;
  otherRemainingTime: number;
};

export function CreatorAdvancedSidebarPanel({
  tokenEstimateText,
  selectedLanguage,
  languages,
  showLanguageSection,
  onToggleLanguageSection,
  onChangeLanguage,
  generationMode,
  submitting,
  onChangeGenerationMode,
  generationHint,
  onConfigChange,
  providerCooldownMode,
  isCooldown,
  otherRemainingTime,
}: CreatorAdvancedSidebarPanelProps) {
  return (
    <div className="space-y-4">
      <div>
        {tokenEstimateText === null ? <p role="status">当前输入暂不可估算</p> : (
          <TokenIndicator text={tokenEstimateText} warningText="⚠️ 输入内容较长，可尝试精简说明、答案或设定。" />
        )}
        <p className="mt-1 text-center text-xs text-[color:var(--app-text-muted)]">输入内容近似估算，包含自由说明、规则约束、问卷回答与启用的设定；不含系统指令、模板包装和输出。</p>
      </div>

      <QuestionnaireLanguageSection
        variant="creator"
        expanded={showLanguageSection}
        onToggle={onToggleLanguageSection}
        languages={languages}
        value={selectedLanguage}
        onChange={onChangeLanguage}
        disabled={submitting}
      />

      <div
        data-creator-advanced-card="generation-mode"
        data-creator-surface="subpanel"
        className={joinCreatorClassNames(CREATOR_SUBPANEL_SURFACE_CLASS, 'p-3')}
      >
        <GenerationModeSwitcher
          label="生成方式"
          value={generationMode}
          disabled={submitting}
          helper={false}
          onChange={onChangeGenerationMode}
        />
        <div className="mt-2 text-xs text-[color:var(--app-text-muted)]">{generationHint}</div>
      </div>

      <div
        data-creator-advanced-card="provider"
        data-creator-surface="subpanel"
        className={joinCreatorClassNames(CREATOR_SUBPANEL_SURFACE_CLASS, 'p-3')}
      >
        <AiProviderSelector onConfigChange={onConfigChange} />
        <p className="mt-2 text-xs text-[color:var(--app-text-subtle)]">使用自有 API Key 可缩短冷却至 3 秒，便于批量迭代生成。</p>
        <ProviderCooldownNotice
          currentMode={providerCooldownMode}
          currentIsCooldown={isCooldown}
          otherRemainingTime={otherRemainingTime}
          className="mt-2 text-xs text-[color:var(--app-text-subtle)]"
        />
      </div>
    </div>
  );
}
