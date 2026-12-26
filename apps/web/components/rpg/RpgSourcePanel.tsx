'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Library } from 'lucide-react';
import { Button } from '@mahoshojo/ui-web/card-library';
import type { RpgProvider, RpgSourcePanelProps } from '@mahoshojo/ui-web/rpg/ports';
import AiProviderSelector, { type UserAIProviderConfig } from '@/components/AiProviderSelector';
import BattleDataModal from '@/components/BattleDataModal';
import { ARENA_PROVIDER_COOLDOWN_BASE_KEY, resolveArenaProviderCooldownConfig } from '@/components/arena/utils/providerCooldown';
import { useProviderModeCooldown } from '@/lib/cooldown';
import { describeRpgProvider, generateWebRpgDraft } from './generation';

export function RpgSourcePanel({ onSelectCard, onProvider, busy }: RpgSourcePanelProps) {
  const [open, setOpen] = useState(false);
  const [settingsOpened, setSettingsOpened] = useState(false);
  const [config, setConfig] = useState<UserAIProviderConfig | null>(null);
  const pending = useRef(false);
  const { isCooldown, remainingTime, startCooldown } = useProviderModeCooldown({
    baseKey: ARENA_PROVIDER_COOLDOWN_BASE_KEY, ...resolveArenaProviderCooldownConfig(config),
  });
  const provider = useMemo<RpgProvider>(() => {
    const current = describeRpgProvider(config);
    const unavailable = current.unavailable ?? (isCooldown ? '生成冷却中，还需 ' + remainingTime + ' 秒。' : undefined);
    return {
      label: current.label,
      hosted: true,
      unavailable,
      async generate(source, signal) {
        if (!config || unavailable) throw new Error(unavailable ?? '请选择生成模型。');
        if (pending.current) throw new Error('正在生成成长方案。');
        pending.current = true;
        try {
          return await generateWebRpgDraft(source, config, signal, startCooldown);
        } finally {
          pending.current = false;
        }
      },
    };
  }, [config, isCooldown, remainingTime, startCooldown]);

  useEffect(() => {
    onProvider(provider);
    return () => onProvider(null);
  }, [onProvider, provider]);

  return <>
    <fieldset className="min-w-0 space-y-3" disabled={busy}>
      <Button onClick={() => setOpen(true)} variant="neutral">
        <Library size={16} aria-hidden />从角色卡库选择
      </Button>
      <details className="text-sm" onToggle={event => { if (event.currentTarget.open) setSettingsOpened(true); }}>
        <summary className="cursor-pointer font-medium text-(--app-accent-strong)">模型与凭据</summary>
        <AiProviderSelector onConfigChange={setConfig} showAvailability={settingsOpened} label="成长方案生成模型" />
      </details>
    </fieldset>
    <BattleDataModal isOpen={open && !busy} onClose={() => setOpen(false)}
      initialTab="local" selectedType="character" allowedTypes={['character']} allowDeckImport={false}
      selectionMode="single" titleOverride="选择历练角色卡"
      onSelectCard={(_, context) => {
        if (busy || pending.current || context.signal?.aborted) return false;
        if (!context.rawSourceData) throw new Error('卡库未能读取角色原文，请重新选择或导入 JSON。');
        onSelectCard(context.rawSourceData);
      }} />
  </>;
}
