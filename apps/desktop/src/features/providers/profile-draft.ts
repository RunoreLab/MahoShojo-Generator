import { ProviderModelIdSchema } from '@mahoshojo/contracts/provider-target';
import { invoke } from '@tauri-apps/api/core';

import {
  DirectProviderProfileV1Schema,
  MAX_DIRECT_PROVIDER_PROFILE_BYTES,
  type DirectProviderProfileV1,
  type DirectProviderAdapter,
} from '@mahoshojo/contracts/provider-profile';
import { isDesktopSecretRef } from '@mahoshojo/contracts/desktop-ipc';
import { DESKTOP_EDITABLE_PROFILE_ADAPTERS } from './protocol-capabilities';

import {
  deleteProviderProfile,
  getProviderProfile,
  listProviderProfileIds,
  saveProviderProfile,
  validateProviderExecutionProfile,
} from '../../platform/provider-profile-bridge';
import {
  deleteProviderSecret,
  hasProviderSecret,
  setProviderSecret,
} from '../../platform/secret-bridge';

/**
 * Provider Profile 的用户级流程编排。
 *
 * 这里承担 UI 不该重复的那部分不变式：
 *
 * - secret 引用在保存前就按凭据目标名规则校验，避免写进库才发现不可用；
 * - 明文只在录入那一刻经过这里，随后立即交给 native 写入操作系统凭据存储，**永不**回读；
 * - 保存走 staged secretRef：先把候选 Profile（指向一次性 ref）过 native 校验，
 *   再写凭据、最后落盘；任一失败删除 staged ref 回滚，不留孤儿引用或半成品凭据。
 */

export const PRESET_OLLAMA = {
  name: 'Ollama',
  baseUrl: 'http://127.0.0.1:11434/v1',
  modelId: '',
} as const;

export const PRESET_LM_STUDIO = {
  name: 'LM Studio',
  baseUrl: 'http://127.0.0.1:1234/v1',
  modelId: '',
} as const;

export const PROVIDER_PRESETS = [PRESET_OLLAMA, PRESET_LM_STUDIO] as const;
export const profileIdPattern = /^[A-Za-z0-9._:-]{1,256}$/u;

/** 与平台桥一致的 invoke 形状：只做转发，不携带任何能力。 */
type InvokeFn = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

const tauriInvoke: InvokeFn = (command, args) => invoke(command, args);

export interface ProfileDraft {
  id: string;
  name: string;
  /** 缺省新连接沿用 Chat Completions；编辑时保留已有协议。 */
  adapter?: DirectProviderAdapter;
  baseUrl: string;
  modelId: string;
  /**
   * 非 loopback 明文 HTTP 的显式用户确认（`transport.allowPublicHttp`）。
   * loopback 地址不需要；缺省按 schema 规则拒绝。
   */
  allowPublicHttp?: boolean;
  /** 明文。只在保存那一刻使用，不进入任何状态之外的持久化路径。 */
  apiKey?: string;
  /**
   * 显式清除已保存的 API Key（DESK-AIP-003）。
   * 保存后 Profile 不再携带 `apiKeyRef`，旧凭据在落盘成功后删除；
   * 与 `apiKey` 同设属于矛盾输入，store 拒绝。
   */
  clearApiKey?: boolean;
}

export class ProfileDraftError extends Error {
  readonly field: string;

  constructor(field: string, message: string) {
    super(message);
    this.name = 'ProfileDraftError';
    this.field = field;
  }
}

export const normalizeProviderApiKeyDraft = (input: string | undefined): string | undefined => {
  const key = input?.trim();
  if (key && /[\p{Cc}\u2028\u2029\ufeff]/u.test(key)) {
    throw new ProfileDraftError('apiKey', 'API Key 内含换行或不可用于请求的字符，请重新粘贴。');
  }
  return key || undefined;
};

/** 派生 secret 引用。它同时是凭据存储的目标名，因此必须满足同一套字符集。 */
export const deriveApiKeyRef = (profileId: string): string => `provider:${profileId}:api-key`;

/**
 * 把草稿装配成完整 Profile。
 *
 * 刻意不接受 `endpoint` 以外的任何出站参数，也不接受 secret header：V1 只支持
 * Chat Completions / Responses / Messages / GenerateContent + 单个 API Key。多一个字段就多一条能影响出站请求的通道。
 */
export const buildProfile = (
  draft: ProfileDraft,
  now: () => string = () => new Date().toISOString(),
  existing?: DirectProviderProfileV1,
): DirectProviderProfileV1 => {
  const modelId = draft.modelId.trim();
  if (modelId !== existing?.modelId && !ProviderModelIdSchema.safeParse(modelId).success) {
    throw new ProfileDraftError('modelId', '模型 ID 需非空、不超过 200 字符且不含控制字符');
  }
  if (!profileIdPattern.test(draft.id)) {
    throw new ProfileDraftError(
      'id',
      'profile id must only contain ASCII letters, digits, dot, underscore, colon or hyphen',
    );
  }
  if (!isDesktopSecretRef(deriveApiKeyRef(draft.id))) {
    throw new ProfileDraftError('id', 'derived secret reference is not a valid credential target');
  }

  const adapter = draft.adapter ?? existing?.adapter ?? 'openai-compatible';
  if (!DESKTOP_EDITABLE_PROFILE_ADAPTERS.has(adapter)) {
    throw new ProfileDraftError('adapter', `当前版本的连接编辑器不支持 ${adapter}`);
  }
  const timestamp = now();
  const candidate = {
    version: 1 as const,
    id: draft.id,
    name: draft.name.trim() || '未命名 Endpoint',
    adapter,
    baseUrl: draft.baseUrl.trim(),
    modelId: draft.modelId.trim(),
    ...(draft.allowPublicHttp === true ? { transport: { allowPublicHttp: true as const } } : {}),
    ...(normalizeProviderApiKeyDraft(draft.apiKey) !== undefined
      ? { apiKeyRef: deriveApiKeyRef(draft.id) }
      : {}),
    createdAt: timestamp,
    updatedAt: timestamp,
  };

  const parsed = DirectProviderProfileV1Schema.safeParse(candidate);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new ProfileDraftError(
      first?.path.join('.') || 'baseUrl',
      first?.message || 'provider profile failed validation',
    );
  }
  if (adapter === 'google') {
    const url = new URL(parsed.data.baseUrl);
    let path: string;
    // 与 Native percent_decode_str 一致：无效的 % 转义按字面量保留。
    try { path = decodeURIComponent(url.pathname.replace(/%(?![0-9a-f]{2})/giu, '%25')).replace(/\/+$/u, ''); }
    catch { throw new ProfileDraftError('baseUrl', 'Google API 根路径包含无效的 URL 编码'); }
    if (parsed.data.baseUrl.includes('?') || parsed.data.baseUrl.includes('#') ||
      path.endsWith('/models') || /:(?:streamGenerateContent|generateContent)/u.test(path)) {
      throw new ProfileDraftError('baseUrl', 'Google 连接需填写含版本路径的 API 根地址，不含查询、片段、末尾 /models 或完整生成方法地址');
    }
    const model = modelId.startsWith('models/') ? modelId.slice('models/'.length) : modelId;
    if (!model || model === '.' || model === '..' || /[/\\?#]/u.test(model) ||
      [...model].some((character) => character.charCodeAt(0) <= 0x1f || (character.charCodeAt(0) >= 0x7f && character.charCodeAt(0) <= 0x9f))) {
      throw new ProfileDraftError('modelId', 'Google 模型 ID 需为单个资源名称，可带 models/ 前缀，不含路径层级、查询或片段');
    }
  }
  return parsed.data;
};

export interface SaveProfileOutcome {
  profile: DirectProviderProfileV1;
  /** 是否写入了新的凭据。false 表示这次没有提供明文，保留既有凭据。 */
  secretWritten: boolean;
}

export const saveProfileDraft = async (
  draft: ProfileDraft,
  now?: () => string,
): Promise<SaveProfileOutcome> => {
  const built = buildProfile(draft, now);
  const apiKey = normalizeProviderApiKeyDraft(draft.apiKey);
  const secretWritten = apiKey !== undefined;
  // staged secretRef：候选 Profile 指向一次性凭据名，校验、写凭据、落盘依次进行；
  // save_provider_profile 失败时删掉 staged ref，旧 Profile + 旧凭据原样不动。
  // ref 不带长 profileId，避免撞凭据目标名的 256 字符上限。
  const stagedRef = secretWritten ? `provider-key:${crypto.randomUUID()}` : undefined;
  const profile = stagedRef !== undefined ? { ...built, apiKeyRef: stagedRef } : built;

  try {
    await validateProviderExecutionProfile(tauriInvoke, profile);
    if (stagedRef !== undefined && apiKey !== undefined) {
      await setProviderSecret(tauriInvoke, stagedRef, apiKey);
    }
    await saveProviderProfile(tauriInvoke, profile);
  } catch (cause) {
    // IPC 报错不代表写入未发生：staged ref 可能已被实际落盘的 Profile 引用，
    // 盲删会留悬空引用。读回记录确认它没被引用才回滚删除；读回本身失败时
    // 保守保留（孤儿 secret 至多浪费一条不可达记录，盲删可能让已落盘
    // Profile 指向不存在的凭据）。
    if (stagedRef !== undefined) {
      const landed = await getProviderProfile(tauriInvoke, profile.id).then(
        (doc) => ({ ok: true as const, doc }),
        () => ({ ok: false as const, doc: null }),
      );
      if (landed.ok && landed.doc?.apiKeyRef !== stagedRef) {
        await deleteProviderSecret(tauriInvoke, stagedRef).catch(() => undefined);
      }
    }
    throw cause;
  }
  return { profile, secretWritten };
};

export const loadProfile = async (profileId: string): Promise<DirectProviderProfileV1 | null> =>
  getProviderProfile(tauriInvoke, profileId);

export const loadProfileIds = async (): Promise<string[]> =>
  listProviderProfileIds(tauriInvoke);

/**
 * 删除 Profile 及其凭据。
 *
 * 先删 Profile 再删凭据：Profile 是索引，凭据是内容。保留孤儿凭据比保留悬空 Profile 安全，
 * 因为前者不会让任何执行路径误用一个已删除的配置。凭据按被删 Profile 实际记录的
 * `apiKeyRef` 删除；读不到 Profile 时才退回派生 ref 做一次清理尝试。
 */
export const removeProfile = async (profileId: string): Promise<void> => {
  const existing = await getProviderProfile(tauriInvoke, profileId).catch(() => null);
  await deleteProviderProfile(tauriInvoke, profileId);
  await deleteProviderSecret(
    tauriInvoke,
    existing?.apiKeyRef ?? deriveApiKeyRef(profileId),
  ).catch(() => undefined);
};

export const profileHasStoredSecret = async (profileId: string): Promise<boolean> => {
  const profile = await getProviderProfile(tauriInvoke, profileId).catch(() => null);
  if (profile?.apiKeyRef === undefined) return false;
  return hasProviderSecret(tauriInvoke, profile.apiKeyRef);
};

export { MAX_DIRECT_PROVIDER_PROFILE_BYTES };
