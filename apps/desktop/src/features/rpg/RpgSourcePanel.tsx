import { useEffect, useMemo } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { RpgSourceSchema, type RpgDraft } from '@mahoshojo/contracts/rpg';
import { CardLibraryModal, mapPublicDataCardRowToSourceData } from '@mahoshojo/ui-web/card-library';
import { useProviderModeCooldown } from '@mahoshojo/ui-web/cooldown';
import type { RpgLibraryProps, RpgProvider, RpgSourcePanelProps } from '@mahoshojo/ui-web/rpg/ports';
import { useDesktopCardLibraryHost } from '../../platform/card-library-host';
import { useDesktopCloudSession } from '../account/use-desktop-cloud-session';
import { resolveDesktopAiTargetForState, type ResolvedDesktopAiTarget } from '../ai-config/desktop-ai-config';
import { DesktopAiProviderPanel } from '../ai-config/desktop-ai-provider-panel';
import { useDesktopAiConfig } from '../ai-config/use-desktop-ai-config';
import { readDesktopMemberRandomCharacter } from '../arena/room-member-source-data';
import { executeRpgGeneration } from './generation';

function describeRecipient(target: ResolvedDesktopAiTarget): string {
  if (target.location === 'server') {
    return target.preset ? '项目生成服务转发至 ' + target.preset.name + '（自备密钥）' : '项目生成服务（站方模型）';
  }
  if (target.providerTarget?.kind === 'chatgpt-plan') return 'OpenAI（ChatGPT 订阅）';
  const name = target.profile?.name ?? target.preset?.name;
  return name ? '客户端直连 ' + name : '客户端直连';
}

export function RpgLibrary({ modal, children }: RpgLibraryProps) {
  const host = useDesktopCardLibraryHost();
  return <>
    {children(async signal => {
      const { row } = await readDesktopMemberRandomCharacter(invoke, host.online, signal);
      return mapPublicDataCardRowToSourceData(row);
    })}
    <CardLibraryModal host={host} {...modal} />
  </>;
}

export function RpgSourcePanel({ onProvider }: RpgSourcePanelProps) {
  const { state, store } = useDesktopAiConfig();
  const { state: cloud, store: cloudStore } = useDesktopCloudSession();
  const target = useMemo(() => resolveDesktopAiTargetForState(state), [state]);
  const { isCooldown, remainingTime, startCooldown } = useProviderModeCooldown({
    baseKey: 'generateBattleCooldown', currentMode: target.providerTarget?.kind === 'preset' ? 'custom' : 'system',
    systemDurationMs: 120_000, customDurationMs: 3_000,
  });

  const provider = useMemo<RpgProvider>(() => {
    const hosted = target.location === 'server';
    const preset = target.providerTarget?.kind === 'preset' ? target.providerTarget.providerId : undefined;
    const unavailable = target.unavailableReason ?? state.overlayError ?? state.modelInputError ?? (
      state.overlayState !== 'ready' || (target.profile && state.profilesState !== 'ready') ? '正在读取模型设置。'
      : !target.providerTarget || (!hosted && !target.mode) ? '请选择可用的模型连接。'
      : state.savingCredential || state.savingConnection || state.deletingConnection ? '正在更新模型连接。'
      : state.generationActive ? '正在生成，请稍候。'
      : preset && state.presetSecretStatus[preset] === 'absent' && !store.getPresetKeyDraft(preset).trim() ? '请为所选供应商填写 API Key。'
      : hosted && (!cloud.bootstrapped || cloud.verification === 'checking' || cloud.authFlow.kind !== 'idle') ? '正在确认账号状态。'
      : hosted && isCooldown ? '生成冷却中，还需 ' + remainingTime + ' 秒。'
      : undefined
    );
    return {
      label: describeRecipient(target),
      hosted,
      unavailable,
      async generate(source, signal) {
        if (unavailable) throw new Error(unavailable);
        signal.throwIfAborted();
        if (store.getSnapshot() !== state || (hosted && cloudStore.getSnapshot() !== cloud)) {
          throw new Error('生成配置或账号已变化，请核对后重试。');
        }
        const input = RpgSourceSchema.parse(source);
        const epoch = cloudStore.getCredentialEpoch();
        const guard = () => {
          signal.throwIfAborted();
          if (hosted && (cloudStore.getCredentialEpoch() !== epoch || cloudStore.getSnapshot() !== cloud)) {
            throw new Error('账号状态已变化，请先确认本次生成结果。');
          }
        };
        let draft: RpgDraft | undefined;
        const cancel = () => store.cancelPreparingGeneration();
        signal.addEventListener('abort', cancel, { once: true });
        try {
          await store.withPreparedGeneration(async prepared => {
            guard();
            if (!prepared.providerTarget || prepared.unavailableReason || prepared.location !== target.location) {
              throw new Error('生成通道不可用，请重新选择。');
            }
            const mode = hosted ? 'hosted-json' : prepared.mode;
            if (!mode) throw new Error('请选择可用的直连模型。');
            draft = await executeRpgGeneration({
              invoke, profileId: prepared.profile?.id ?? '', providerTarget: prepared.providerTarget,
              onHostedDispatchSettled: seconds => startCooldown(seconds === undefined ? undefined : Math.min(seconds, 86_400) * 1_000),
            }, input, {
              mode, requestId: crypto.randomUUID(), generationMode: 'non-stream',
              modelId: prepared.modelId ?? undefined, overrides: prepared.generationOverrides,
            }, signal);
            guard();
          });
          signal.throwIfAborted();
          if (!draft) throw new Error('已有生成请求正在执行。');
          return draft;
        } finally {
          signal.removeEventListener('abort', cancel);
        }
      },
    };
  }, [cloud, cloudStore, isCooldown, remainingTime, startCooldown, state, store, target]);

  useEffect(() => {
    onProvider(provider);
    return () => onProvider(null);
  }, [onProvider, provider]);

  return <DesktopAiProviderPanel generationMode="non-stream" showConnectionTest={false}
    copy={{ serverOutput: { stream: '流式输出', nonStream: '成长方案' }, payloadNoun: '名字与设定摘录',
      emptyProfilesHint: '请选择模型连接。', serverFootnote: '项目服务仅接收预览过的角色资料。' }} />;
}
