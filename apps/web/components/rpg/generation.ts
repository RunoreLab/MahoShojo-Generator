import { AI_PROVIDER_PRESETS, SYSTEM_PROVIDER_OPTION } from '@mahoshojo/ai-core/provider-catalog';
import { RpgEvidenceError, validateRpgDraft } from '@mahoshojo/ai-core/rpg';
import { RpgBlueprintRequestSchema, type RpgDraft, type RpgSource } from '@mahoshojo/contracts/rpg';
import { buildCustomProviderRequestPayload, type UserAIProviderConfig } from '@/lib/ai/custom-provider';
import { authStorage, AuthIdentityChangedError } from '@/lib/auth';
import { resolveApiErrorMessage } from '@/lib/client/apiError';
import { createGenerationApiIntent, GenerationApiClientError } from '@/lib/hono-api-client';

export function describeRpgProvider(config: UserAIProviderConfig | null) {
  if (!config) return { label: '项目生成服务', unavailable: '请先选择生成模型。' };
  if (config.providerId === 'system') {
    const label = '项目生成服务（站方模型）';
    if (!SYSTEM_PROVIDER_OPTION.models.some(model => model.value === config.modelId)) {
      return { label, unavailable: '所选站方模型已不可用，请重新选择。' };
    }
    return { label };
  }
  const preset = AI_PROVIDER_PRESETS.find(item => item.id === config.providerId);
  const label = preset ? '项目生成服务转发至 ' + preset.name + '（自备密钥）' : '项目生成服务';
  if (!preset || !config.modelId.trim() || config.modelId === 'default') {
    return { label, unavailable: '请选择可用的供应商和模型。' };
  }
  if (!config.apiKey.trim()) return { label, unavailable: '请为所选供应商填写 API Key。' };
  return { label };
}

export async function generateWebRpgDraft(
  source: RpgSource,
  config: UserAIProviderConfig,
  signal: AbortSignal,
  startCooldown: (durationMs?: number) => void,
): Promise<RpgDraft> {
  signal.throwIfAborted();
  const unavailable = describeRpgProvider(config).unavailable;
  if (unavailable) throw new Error(unavailable);
  const input = RpgBlueprintRequestSchema.parse({ source, requestId: crypto.randomUUID() });
  // 凭据、资料和生成偏好在首次 await 前冻结。缺失的 BYOK 绝不能折叠成系统默认。
  const customProvider = buildCustomProviderRequestPayload(config.providerId === 'system' ? { ...config, apiKey: '' } : config);
  if (!customProvider && config.providerId !== 'system') throw new Error('所选供应商配置不完整。');
  const body = JSON.stringify({ ...input, customProvider });
  const { identity, headers } = await authStorage.getOwnedAuthHeaders();
  const guard = () => {
    signal.throwIfAborted();
    if (!identity.isCurrent()) throw new AuthIdentityChangedError();
  };
  guard();
  const { Authorization, ...activity } = headers;
  let dispatched = false;
  const intent = createGenerationApiIntent({
    auth: {
      getAuthHeader: async () => Authorization ?? null,
      getActivityHeaders: async () => activity,
    },
    beforeDispatch() {
      guard();
      dispatched = true;
    },
  });

  let retryMs: number | undefined;
  try {
    const response = await intent.dispatch('/api/generate-rpg-blueprint', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal, body,
    });
    let payload: unknown;
    try {
      payload = await response.json();
    } catch (error) {
      if (error instanceof GenerationApiClientError) throw error;
      throw new Error('暂时无法确认成长方案请求的结果，请勿立即重复提交。');
    }
    guard();
    if (!response.ok) {
      if (response.status === 429) {
        const seconds = Number(response.headers.get('Retry-After') ||
          (payload && typeof payload === 'object' && 'retryAfterSeconds' in payload ? payload.retryAfterSeconds : undefined));
        if (Number.isSafeInteger(seconds) && seconds > 0) retryMs = Math.min(seconds, 86_400) * 1_000;
      }
      throw new Error(resolveApiErrorMessage({ payload, fallback: '成长方案生成失败，请稍后再试。' }));
    }
    try {
      return validateRpgDraft(payload && typeof payload === 'object' && 'draft' in payload ? payload.draft : null, input.source);
    } catch (error) {
      if (error instanceof RpgEvidenceError) throw error;
      throw new Error('成长方案格式不符合规则，未写入本地存档。');
    }
  } finally {
    // 预检/身份校验失败不计冷却。发出后中断或无法确认结果均不自动重发。
    if (dispatched) startCooldown(retryMs);
  }
}
