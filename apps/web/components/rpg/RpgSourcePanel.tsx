'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { mapPublicDataCardRowToSourceData } from '@mahoshojo/ui-web/card-library';
import type { RpgLibraryProps, RpgProvider, RpgSourcePanelProps } from '@mahoshojo/ui-web/rpg/ports';
import AiProviderSelector, { type UserAIProviderConfig } from '@/components/AiProviderSelector';
import BattleDataModal from '@/components/BattleDataModal';
import { ARENA_PROVIDER_COOLDOWN_BASE_KEY, resolveArenaProviderCooldownConfig } from '@/components/arena/utils/providerCooldown';
import { useProviderModeCooldown } from '@/lib/cooldown';
import { describeRpgProvider, generateWebRpgDraft } from './generation';

async function readRandomCharacter(signal: AbortSignal) {
  const response = await fetch('/api/random-public-card?type=character', { signal });
  if (!response.ok) throw new Error(response.status === 404 ? '暂时没有可匹配的公开角色。' : '无法获取随机公开角色，请重试。');
  const result = await response.json() as { success?: boolean; card?: Record<string, unknown> };
  signal.throwIfAborted();
  const card = result?.card;
  if (result?.success !== true || card?.type !== 'character' || (card.is_public !== true && card.is_public !== 1)
    || card.review_status !== 'approved' || card.deleted_at != null) throw new Error('未能读取公开角色，请重新匹配。');
  return mapPublicDataCardRowToSourceData(card);
}

export function RpgLibrary({ modal, children }: RpgLibraryProps) {
  return <>{children(readRandomCharacter)}<BattleDataModal {...modal} /></>;
}

export function RpgSourcePanel({ onProvider, showAvailability }: RpgSourcePanelProps) {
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

  return <AiProviderSelector onConfigChange={setConfig} showAvailability={showAvailability} label="成长方案生成模型" />;
}
