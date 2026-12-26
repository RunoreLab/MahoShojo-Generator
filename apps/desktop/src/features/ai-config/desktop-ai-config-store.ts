// Desktop AI 配置的单一事实源（overlay store）。
//
// 两类状态合成一份快照：
// - overlay：用户偏好（当前选择 / 隐藏预设 / 生成覆盖），同步持久化到注入的 KV
//   端口（Desktop 上是 localStorage，只含非敏感数据，secret 永不进入）；
// - profiles：native 存储的 `DirectProviderProfileV1` 集合 + 各自的凭据存在性，
//   经既有 bridge 异步加载。
//
// 设置页与生成入口共享同一个 store 实例（见 `use-desktop-ai-config.ts` 的
// 模块级单例），两处消费的就是同一份 `resolveDesktopAiTarget` 结果——不允许
// 再长出一套平行的「详情页自己选 Profile」状态。

import { DesktopChatGptStatusSchema, ProviderModelIdSchema, presetApiKeyRef, type DesktopChatGptStatus, type DesktopProviderTarget } from '@mahoshojo/contracts/provider-target';
import { AI_PROVIDER_PRESETS } from '@mahoshojo/ai-core/provider-catalog';
import type { DirectProviderProfileV1 } from '@mahoshojo/contracts/provider-profile';
import type { UserGenerationOverrides } from '@mahoshojo/ai-core/generation-settings';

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
import {
  ProfileDraftError,
  buildProfile,
  normalizeProviderApiKeyDraft,
  type ProfileDraft,
} from '../providers/profile-draft';

import {
  DESKTOP_AI_CONFIG_DEFAULT_OVERLAY,
  DESKTOP_EDITABLE_PROFILE_ADAPTERS,
  DESKTOP_SYSTEM_OVERRIDES_SCOPE,
  isDesktopSystemModelId,
  parseDesktopAiConfigOverlay,
  serializeDesktopAiConfigOverlay,
  resolveDesktopAiTargetForState,
  selectedProviderTarget,
  type ChatgptReasoningLevel,
  type DesktopPresetSelection,
  type ResolvedDesktopAiTarget,
  type DesktopAiConfigOverlay,
  type DesktopAiSelection,
  type DesktopProfileModelSelection,
  type DesktopSecretPresence,
} from './desktop-ai-config';

export const DESKTOP_AI_CONFIG_STORAGE_KEY = 'mahoshojo.desktop.ai-config.v1';
const MAX_OVERLAY_CHARACTERS = 256 * 1024;

/** 与平台桥一致的 invoke 形状。 */
export type DesktopAiConfigInvokeFn = (
  command: string,
  args?: Record<string, unknown>,
) => Promise<unknown>;

export interface DesktopAiConfigKvStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface DesktopAiConfigDeps {
  storage: DesktopAiConfigKvStorage;
  invoke: DesktopAiConfigInvokeFn;
  now?: () => string;
}

export type DesktopAiConfigOverlayState = 'loading' | 'ready' | 'blocked';
export type DesktopAiProfilesState = 'idle' | 'loading' | 'ready' | 'failed';

export interface DesktopAiConfigState {
  overlayState: DesktopAiConfigOverlayState;
  /** overlay 损坏时的可读原因；blocked 期间拒绝一切写入，直到显式重置。 */
  overlayError: string | null;
  selection: DesktopAiSelection;
  hiddenPresetIds: ReadonlySet<string>;
  generationOverrides: Readonly<Record<string, Readonly<Record<string, UserGenerationOverrides>>>>;
  /** profileId → 模型选择/自定义清单（DESK-AIP-006）；值不可变。 */
  modelsByProfileId: Readonly<Record<string, DesktopProfileModelSelection>>;
  profiles: readonly DirectProviderProfileV1[];
  profilesState: DesktopAiProfilesState;
  profilesError: string | null;
  /** profileId → 凭据存在性；只回答存在性，永不读回明文。 */
  secretStatus: Readonly<Record<string, DesktopSecretPresence>>;
  savingConnection: boolean;
  /** 删除事务覆盖 Profile、旧凭据清理与列表刷新。 */
  deletingConnection: boolean;
  presetsByProviderId: Readonly<Record<string, DesktopPresetSelection>>;
  presetSecretStatus: Readonly<Record<string, DesktopSecretPresence>>;
  credentialDraftRevision: number;
  generationActive: boolean;
  savingCredential: boolean;
  modelInputError: string | null;
  chatgptPlan: DesktopChatGptStatus | null;
  chatgptReasoning?: DesktopAiConfigOverlay['chatgptReasoning'];
  chatgptOperation: 'load' | 'connect' | 'disconnect' | null;
  chatgptError: string | null;
}

/**
 * `saveConnection` 的分阶段结果（r1-B 部分成功收口）。
 * - `profileId`：已提交保存的 Profile ID；
 * - `persisted`：native 记录核验——Profile 已落盘可读。保存主流程成功但
 *   列表刷新/激活跟不上时，调用方据此如实呈现「已保存」而不是误报失败。
 */
export interface DesktopSaveConnectionResult {
  profileId: string;
  persisted: boolean;
}

/**
 * Profile 文档的规范序列化：对象键排序、数组保序。
 * native 按 opaque JSON 存取，回读字段序可能与写入时不同；比较
 * 「落盘的是不是本次提交的候选」必须用与字段序无关的口径。
 */
const canonicalJson = (value: unknown): string => {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.keys(value as Record<string, unknown>)
      // Zod optional 字段可以显式为 undefined；真实 JSON 写入会省略它。
      // 回读核验必须采用同样语义，否则会误删已被提交 Profile 引用的 staged Key。
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`,
      );
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
};

/**
 * 保存事务在 native 提交阶段失败的错误投影（D5.1-AIP-r1-r1）。
 *
 * 到这一步说明候选 Profile 已装配、native 校验/凭据写入/落盘中至少一步
 * 已发起——IPC 报错不代表写入未发生，结果处于「不确定」区间。错误携带
 * 本次提交的候选 Profile，调用方用 `isSubmittedProfilePersisted(candidate)`
 * 核验「落盘的是不是这一版」：编辑既有连接失败时旧版本仍在，「同 ID 记录
 * 存在」的存在性核验会把失败误报成已保存。
 */
export class DesktopSaveConnectionCommitError extends Error {
  /** 本次提交尝试落盘的候选 Profile。 */
  readonly candidate: DirectProviderProfileV1;

  constructor(candidate: DirectProviderProfileV1, cause: unknown) {
    super(cause instanceof Error ? cause.message : '连接保存失败');
    this.name = 'DesktopSaveConnectionCommitError';
    this.candidate = candidate;
    this.cause = cause;
  }
}

const INITIAL_STATE: DesktopAiConfigState = {
  overlayState: 'loading',
  overlayError: null,
  selection: DESKTOP_AI_CONFIG_DEFAULT_OVERLAY.selection,
  hiddenPresetIds: new Set(),
  generationOverrides: {},
  modelsByProfileId: {},
  profiles: [],
  profilesState: 'idle',
  profilesError: null,
  secretStatus: {},
  savingConnection: false,
  deletingConnection: false,
  presetsByProviderId: {}, presetSecretStatus: {}, credentialDraftRevision: 0, generationActive: false, savingCredential: false, modelInputError: null,
  chatgptPlan: null, chatgptOperation: null, chatgptError: null,
};

export class DesktopAiConfigStore {
  private state: DesktopAiConfigState = INITIAL_STATE;
  private readonly listeners = new Set<() => void>();
  private overlay: DesktopAiConfigOverlay = DESKTOP_AI_CONFIG_DEFAULT_OVERLAY;
  private initialized = false;
  private readonly presetProbeEpoch = new Map<string, number>();
  private readonly presetKeyDrafts = new Map<string, string>();
  private generationEpoch = 0;
  // User credential intent, unlike draft cleanup after persisting that exact Key.
  private credentialIntentRevision = 0;
  getCredentialIntentRevision = (): number => this.credentialIntentRevision;
  private preparing = false;
  private profilesPromise: Promise<void> | null = null;
  /** Native Profile 发生变更后，不接受变更前发起的列表结果。 */
  private profilesEpoch = 0;

  constructor(private readonly deps: DesktopAiConfigDeps) {}

  getSnapshot = (): DesktopAiConfigState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private publish(patch: Partial<DesktopAiConfigState>): void {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((listener) => listener());
  }

  private publishOverlay(): void {
    this.publish({
      selection: { ...this.overlay.selection, clientConnectionId: this.overlay.selection.clientTarget?.kind === 'custom' ? this.overlay.selection.clientTarget.profileId : this.overlay.selection.clientTarget === undefined ? this.overlay.selection.clientConnectionId : null },
      chatgptReasoning: this.overlay.chatgptReasoning,
      presetsByProviderId: this.overlay.presetsByProviderId ?? {},
      hiddenPresetIds: new Set(this.overlay.hiddenPresetIds),
      // 字典保持 null-prototype：profileId/modelId 可能是 "__proto__" 这类合法
      // 标识符，普通对象消费它们时会碰到原型语义。
      generationOverrides: Object.assign(
        Object.create(null) as Record<string, Record<string, UserGenerationOverrides>>,
        this.overlay.generationOverrides,
      ),
      modelsByProfileId: Object.assign(
        Object.create(null) as Record<string, DesktopProfileModelSelection>,
        this.overlay.modelsByProfileId,
      ),
    });
  }

  private get overlayWritable(): boolean {
    return this.state.overlayState === 'ready';
  }

  /**
   * 受检 overlay 提交（r1-B 原子性收口）：候选快照 → 持久化 → 替换内存 → 发布。
   *
   * 写盘失败（超限 / storage 异常）时**先**抛出，`this.overlay` 保持上一有效
   * 状态——内存与磁盘不会分叉，也不会把失败的修改残留在内存里等下一次成功
   * 写入时偷偷带落盘。blocked 状态一律不写。
   */
  private commitOverlay(
    mutate: (overlay: DesktopAiConfigOverlay) => DesktopAiConfigOverlay,
  ): void {
    if (!this.overlayWritable) return;
    if (this.state.generationActive || this.state.savingCredential) throw new Error('生成期间请勿修改 AI 配置');
    const candidate = mutate(this.overlay);
    const raw = serializeDesktopAiConfigOverlay(candidate);
    if (raw.length > MAX_OVERLAY_CHARACTERS) {
      throw new Error('AI 配置超过大小限制，未写入');
    }
    this.deps.storage.setItem(DESKTOP_AI_CONFIG_STORAGE_KEY, raw);
    this.overlay = candidate;
    this.publishOverlay();
  }

  /** 幂等初始化：overlay 同步读取，profiles 异步加载。 */
  init = (): void => {
    if (this.initialized) return;
    this.initialized = true;

    try {
      const raw = this.deps.storage.getItem(DESKTOP_AI_CONFIG_STORAGE_KEY);
      if (raw !== null) {
        this.overlay = parseDesktopAiConfigOverlay(raw);
      }
      this.state = { ...this.state, overlayState: 'ready' };
      this.publishOverlay();
    } catch (cause) {
      this.publish({
        overlayState: 'blocked',
        overlayError:
          cause instanceof Error ? cause.message : 'AI 配置无法解析，已阻止写入以保护原数据',
      });
      return;
    }

    void this.refreshProfiles();
    void this.refreshChatgptPlan();
  };

  /** 损坏 overlay 的显式逃生门：清空后回到默认并允许重新写入。 */
  resetBlockedOverlay = (): void => {
    if (this.state.overlayState !== 'blocked') return;
    this.deps.storage.removeItem(DESKTOP_AI_CONFIG_STORAGE_KEY);
    this.overlay = DESKTOP_AI_CONFIG_DEFAULT_OVERLAY;
    this.state = { ...this.state, overlayState: 'ready', overlayError: null };
    this.publishOverlay();
    void this.refreshProfiles();
  };

  refreshProfiles = async (): Promise<void> => {
    if (this.profilesPromise) return this.profilesPromise;
    const epoch = this.profilesEpoch;
    this.publish({ profilesState: 'loading', profilesError: null });
    this.profilesPromise = (async () => {
      try {
        const ids = await listProviderProfileIds(this.deps.invoke);
        const loaded = await Promise.all(
          ids.map((id) => getProviderProfile(this.deps.invoke, id)),
        );
        const profiles = loaded.filter(
          (profile): profile is DirectProviderProfileV1 => profile !== null,
        );

        const secretEntries = await Promise.all(
          profiles.map(async (profile) => {
            if (profile.apiKeyRef === undefined) {
              return [profile.id, 'absent'] as const;
            }
            try {
              const present = await hasProviderSecret(this.deps.invoke, profile.apiKeyRef);
              return [profile.id, present ? 'present' : 'absent'] as const;
            } catch {
              // 凭据存在性查询失败时不猜测：标记 error，由 UI 明确显示存储读取失败。
              return [profile.id, 'error'] as const;
            }
          }),
        );

        if (epoch !== this.profilesEpoch) return;

        // 清理指向已删除连接的孤儿 overrides。选择本身**不**被改写：
        // 悬空的 clientConnectionId 保留原 ID 由解析层给出诊断（DESK-ONLINE-002
        // 要求显式解除/替换引用，不做 silent fallback）。
        // `system` scope 属于「使用系统默认配置」通道，不是孤儿 Profile 数据。
        const knownIds = new Set(profiles.map((profile) => profile.id));
        const isLiveScope = (scopeId: string) =>
          scopeId === DESKTOP_SYSTEM_OVERRIDES_SCOPE || knownIds.has(scopeId);
        const generationOverrides = Object.fromEntries(
          Object.entries(this.overlay.generationOverrides).filter(([scopeId]) =>
            isLiveScope(scopeId),
          ),
        );
        const modelsByProfileId = Object.fromEntries(
          Object.entries(this.overlay.modelsByProfileId).filter(([profileId]) =>
            knownIds.has(profileId),
          ),
        );
        try {
          this.commitOverlay((overlay) => ({
            ...overlay,
            generationOverrides,
            modelsByProfileId,
          }));
        } catch {
          // 孤儿清理是尽力而为的卫生动作：写盘失败时内存与磁盘继续保持
          // 上一有效状态（含未清理的孤儿条目），不影响 profiles 加载结果。
        }

        this.publish({
          profiles,
          profilesState: 'ready',
          secretStatus: Object.fromEntries(secretEntries),
        });
      } catch (cause) {
        if (epoch !== this.profilesEpoch) return;
        const detail = cause instanceof Error ? cause.message : '';
        this.publish({
          profilesState: 'failed',
          profilesError:
            `本地 Provider 配置加载失败，可以稍后重试。${detail ? `（${detail}）` : ''}`,
        });
      } finally {
        if (epoch === this.profilesEpoch) this.profilesPromise = null;
      }
    })();
    return this.profilesPromise;
  };

  private invalidateProfilesRefresh(): void {
    this.profilesEpoch += 1;
    this.profilesPromise = null;
  }

  /** 只改执行位置偏好；客户端连接选择保持不变（两个维度正交）。 */
  selectExecutionLocation = (location: 'client' | 'server'): void => {
    this.commitOverlay((overlay) => ({
      ...overlay,
      selection: { ...overlay.selection, executionPreference: location },
    }));
    this.publish({ modelInputError: null });
  };

  /**
   * 只改记忆里的客户端连接，**不**顺带切换执行位置。
   * 「选一条连接准备给客户端用」与「现在用客户端执行」是两件事：
   * 服务器偏好下编辑/选择连接不应偷改执行偏好（D5.0c 开放 server 后才有
   * 现实意义，但解耦现在就冻结进 API）。「立即用它执行」的完整激活
   * 语义走 `activateConnection`。
   */
  selectClientConnection = (profileId: string): void => {
    this.commitOverlay((overlay) => ({
      ...overlay,
      selection: { ...overlay.selection, clientTarget: { kind: 'custom', profileId } },
    }));
  };

  /**
   * 选择「使用系统默认配置」通道的模型（与 Web `system + modelId` 同语义）。
   * 只写非秘密偏好；不在公开清单内的模型 ID 拒绝写入——悬空值保留由解析层
   * 诊断，写入路径不接受未知值。
   */
  selectSystemModel = (modelId: string): void => {
    const trimmed = modelId.trim();
    if (!isDesktopSystemModelId(trimmed)) return;
    this.commitOverlay((overlay) => ({
      ...overlay,
      selection: { ...overlay.selection, systemModelId: trimmed },
    }));
    this.publish({ modelInputError: null });
  };

  /**
   * 「设为当前 / 保存并使用」的原子激活（DESK-AIP-003.3）。
   *
   * `executionPreference='client'` + `clientConnectionId` + `selectedModelId`
   * 是**同一次**受检 overlay 更新：一次 mutate → persist → publish，
   * 不是三个可独立失败的 setter 顺次调用。失败（超限/存储写入失败）时
   * overlay 不落盘、UI 不发布——由调用方把「已保存但未启用」如实呈现，
   * 重试永远针对同一个 Profile ID。
   *
   * `modelId` 省略时沿用该连接已存的选择偏好；已存偏好悬空则回落默认模型
   * 重建立效（这是显式激活操作，不属于静默回落）。未知 Profile 或不在
   * 候选清单的 `modelId` 拒绝写入。
   */
  activateConnection = (profileId: string, modelId?: string): void => {
    if (!this.overlayWritable) return;
    const profile = this.state.profiles.find((item) => item.id === profileId);
    if (!profile) return;
    const entry = this.overlay.modelsByProfileId[profileId];
    const available = new Set([profile.modelId, ...(entry?.customModelIds ?? []), ...(entry?.inlineModelId ? [entry.inlineModelId] : [])]);
    if (modelId !== undefined && !available.has(modelId)) return;
    const selectedModelId =
      modelId ?? entry?.inlineModelId ??
      (entry?.selectedModelId !== undefined && available.has(entry.selectedModelId)
        ? entry.selectedModelId
        : profile.modelId);
    this.commitOverlay((overlay) => ({
      ...overlay,
      selection: {
        executionPreference: 'client',
        clientConnectionId: null,
        clientTarget: { kind: 'custom', profileId },
        serverTarget: overlay.selection.serverTarget,
        systemModelId: overlay.selection.systemModelId,
      },
      modelsByProfileId: Object.assign(
        Object.create(null) as Record<string, DesktopProfileModelSelection>,
        overlay.modelsByProfileId,
        {
          [profileId]: {
            ...(entry?.inlineModelId === selectedModelId ? { inlineModelId: selectedModelId } : {}),
            customModelIds: entry?.customModelIds ?? [],
            selectedModelId,
          },
        },
      ),
    }));
  };

  selectProviderTarget = (target: DesktopProviderTarget): void => {
    const location = this.state.selection.executionPreference;
    if (location === 'client' && target.kind !== 'system') {
      this.commitOverlay((overlay) => ({ ...overlay, selection: { ...overlay.selection, clientTarget: target } }));
    } else if (location === 'server' && (target.kind === 'system' || target.kind === 'preset')) {
      this.commitOverlay((overlay) => ({ ...overlay, selection: { ...overlay.selection, serverTarget: target } }));
    } else {
      throw new Error('该供应商目标不支持当前执行位置');
    }
    this.publish({ modelInputError: null });
    if (target.kind === 'preset') void this.refreshPresetSecret(target.providerId);
  };

  private publishChatgptPlan(plan: DesktopChatGptStatus): void {
    const current = this.state.chatgptPlan;
    const changed = current ? current.connectionId !== plan.connectionId || current.connected !== plan.connected : plan.connected;
    this.publish({ chatgptPlan: plan, credentialDraftRevision: this.state.credentialDraftRevision +
      (changed ? 1 : 0) });
  }

  private chatgptAction = async (operation: NonNullable<DesktopAiConfigState['chatgptOperation']>, work: () => Promise<void>): Promise<void> => {
    if (this.state.chatgptOperation !== null) return;
    this.publish({ chatgptOperation: operation, chatgptError: null });
    try { await work(); }
    catch (cause) {
      this.publish({ chatgptError: typeof cause === 'object' && cause !== null && 'message' in cause && typeof cause.message === 'string'
        ? cause.message : '无法更新 ChatGPT 订阅连接。' });
    } finally { this.publish({ chatgptOperation: null }); }
  };

  private readChatgptPlan = async (command: string, args?: Record<string, unknown>): Promise<DesktopChatGptStatus> =>
    DesktopChatGptStatusSchema.parse(await this.deps.invoke(command, args));

  private loadChatgptModels = async (): Promise<void> => {
    if (!this.state.chatgptPlan?.connected) return;
    try { this.publishChatgptPlan(await this.readChatgptPlan('chatgpt_plan_models')); }
    catch (cause) {
      // A terminal refresh error can clear the Native grant before the directory call returns.
      const status = await this.readChatgptPlan('chatgpt_plan_status').catch(() => null);
      if (status) this.publishChatgptPlan(status);
      throw cause;
    }
  };

  refreshChatgptPlan = (): Promise<void> => this.chatgptAction('load', async () => {
    this.publishChatgptPlan(await this.readChatgptPlan('chatgpt_plan_status'));
    await this.loadChatgptModels();
  });

  connectChatgptPlan = (differentAccount = false): Promise<void> => this.chatgptAction('connect', async () => {
    const plan = await this.readChatgptPlan('chatgpt_plan_connect', { differentAccount });
    this.publishChatgptPlan(plan);
    if (plan.connected) this.publish({ chatgptOperation: 'load' });
    await this.loadChatgptModels();
  });

  cancelChatgptPlanConnect = async (): Promise<void> => {
    if (this.state.chatgptOperation !== 'connect') return;
    try { await this.deps.invoke('chatgpt_plan_cancel_connect'); }
    catch { this.publish({ chatgptError: '无法取消 ChatGPT 授权。' }); }
  };

  disconnectChatgptPlan = (): Promise<void> => this.chatgptAction('disconnect', async () => {
    const connectionId = this.state.chatgptPlan?.connectionId;
    if (!connectionId) return;
    this.publishChatgptPlan(await this.readChatgptPlan('chatgpt_plan_disconnect', { connectionId }));
  });

  activateChatgptPlan = (): void => {
    const plan = this.state.chatgptPlan;
    if (!plan?.connected || !plan.connectionId || !plan.models.length) throw new Error('请先连接 ChatGPT 订阅并加载模型。');
    const connectionId = plan.connectionId;
    this.commitOverlay((overlay) => ({ ...overlay, selection: { ...overlay.selection,
      executionPreference: 'client', clientConnectionId: null, clientTarget: { kind: 'chatgpt-plan', connectionId } } }));
    this.publish({ modelInputError: null });
  };

  selectChatgptPlanModel = (modelId: string): void => {
    const plan = this.state.chatgptPlan;
    if (!plan?.connected || !plan.connectionId || !plan.models.some((model) => model.id === modelId)) throw new Error('请选择该订阅可用的模型。');
    const chatgptModel = { connectionId: plan.connectionId, modelId };
    this.commitOverlay((overlay) => ({ ...overlay, selection: { ...overlay.selection, chatgptModel } }));
    this.publish({ modelInputError: null });
  };

  setChatgptReasoning = (connectionId: string, modelId: string, level?: ChatgptReasoningLevel): void => {
    const plan = this.state.chatgptPlan;
    const levels = plan?.models.find(model => model.id === modelId)?.reasoningLevels;
    if (!plan?.connected || plan.connectionId !== connectionId || !levels?.length ||
        (level !== undefined && !levels.includes(level))) throw new Error('请选择当前订阅模型支持的推理档位。');
    this.commitOverlay(overlay => {
      const pref = overlay.chatgptReasoning;
      const levelsByModel = Object.assign(Object.create(null) as Record<string, ChatgptReasoningLevel>,
        pref?.connectionId === connectionId ? pref.levelsByModel : {});
      if (level !== undefined) levelsByModel[modelId] = level;
      else delete levelsByModel[modelId];
      return { ...overlay, chatgptReasoning: Object.keys(levelsByModel).length ? { connectionId, levelsByModel } : undefined };
    });
  };

  selectPresetModel = (providerId: string, modelId: string): void => {
    const parsed = ProviderModelIdSchema.safeParse(modelId);
    if (!parsed.success) throw new Error('模型 ID 无效：需非空、不超过 200 字符且不含控制字符');
    this.commitOverlay((overlay) => ({ ...overlay, presetsByProviderId: { ...overlay.presetsByProviderId, [providerId]: { ...overlay.presetsByProviderId?.[providerId], generationOverrides: overlay.presetsByProviderId?.[providerId]?.generationOverrides ?? Object.create(null) as Record<string, UserGenerationOverrides>, selectedModelId: parsed.data } } }));
    this.publish({ modelInputError: null });
  };

  useInlineModel = (modelId: string): void => {
    const target = selectedProviderTarget(this.state.selection);
    const parsed = ProviderModelIdSchema.safeParse(modelId);
    if (!parsed.success) {
      this.publish({ modelInputError: '模型 ID 无效：需非空、不超过 200 字符且不含控制字符' });
      return;
    }
    try {
      if (target?.kind === 'preset') this.selectPresetModel(target.providerId, parsed.data);
      if (target?.kind === 'custom') {
        const entry = this.overlay.modelsByProfileId[target.profileId];
        this.writeModelSelection(target.profileId, {
          ...entry,
          inlineModelId: parsed.data,
          customModelIds: entry?.customModelIds ?? [],
        });
      }
      this.publish({ modelInputError: null });
    } catch (cause) {
      // 输入框保留用户所填值时，不能因写盘失败静默使用上一次的模型发请求。
      this.publish({ modelInputError: '模型选择未保存，请重试或重新选择模型' });
      throw cause;
    }
  };

  setPresetGenerationOverrides = (providerId: string, modelId: string, overrides: UserGenerationOverrides | undefined): void => {
    this.commitOverlay((overlay) => {
      const entry = overlay.presetsByProviderId?.[providerId];
      const next = Object.assign(Object.create(null) as Record<string, UserGenerationOverrides>, entry?.generationOverrides);
      if (overrides === undefined) delete next[modelId]; else next[modelId] = overrides;
      return { ...overlay, presetsByProviderId: { ...overlay.presetsByProviderId, [providerId]: { ...entry, generationOverrides: next } } };
    });
  };

  getPresetKeyDraft = (providerId: string): string => this.presetKeyDrafts.get(providerId) ?? '';
  setPresetKeyDraft = (providerId: string, value: string): void => {
    if (this.state.generationActive || this.state.savingCredential) throw new Error('生成期间请勿更换凭据');
    this.presetKeyDrafts.set(providerId, value);
    this.credentialIntentRevision += 1;
    this.publish({ credentialDraftRevision: this.state.credentialDraftRevision + 1 });
  };
  private setPresetStatus(providerId: string, status: DesktopSecretPresence): void {
    this.invalidatePresetProbe(providerId);
    this.publish({ presetSecretStatus: { ...this.state.presetSecretStatus, [providerId]: status } });
  }
  private invalidatePresetProbe(providerId: string): number {
    const epoch = (this.presetProbeEpoch.get(providerId) ?? 0) + 1;
    this.presetProbeEpoch.set(providerId, epoch);
    return epoch;
  }
  refreshPresetSecret = async (providerId: string): Promise<void> => {
    const epoch = this.invalidatePresetProbe(providerId);
    try {
      const present = await hasProviderSecret(this.deps.invoke, presetApiKeyRef(providerId));
      if (this.presetProbeEpoch.get(providerId) === epoch) this.setPresetStatus(providerId, present ? 'present' : 'absent');
    } catch {
      if (this.presetProbeEpoch.get(providerId) === epoch) this.setPresetStatus(providerId, 'error');
    }
  };
  savePresetKey = async (providerId: string): Promise<void> => {
    if (this.state.generationActive || this.state.savingCredential) throw new Error('生成期间请勿更换凭据');
    this.publish({ savingCredential: true });
    try { await this.persistPresetKey(providerId); } finally { this.publish({ savingCredential: false }); }
  };
  private async persistPresetKey(providerId: string): Promise<void> {
    if (!AI_PROVIDER_PRESETS.some((entry) => entry.id === providerId)) throw new Error('供应商已不在项目目录中');
    this.invalidatePresetProbe(providerId);
    const key = normalizeProviderApiKeyDraft(this.getPresetKeyDraft(providerId));
    let present: boolean;
    try {
      if (key) {
        await setProviderSecret(this.deps.invoke, presetApiKeyRef(providerId), key);
        present = true;
      } else {
        present = await hasProviderSecret(this.deps.invoke, presetApiKeyRef(providerId));
      }
    } catch (cause) {
      this.setPresetStatus(providerId, 'error');
      throw cause;
    }
    if (!present) {
      this.setPresetStatus(providerId, 'absent');
      throw new Error('请填写 API Key');
    }
    if (key) {
      this.presetKeyDrafts.delete(providerId);
      this.publish({ credentialDraftRevision: this.state.credentialDraftRevision + 1 });
    }
    this.setPresetStatus(providerId, 'present');
  }
  clearPresetKey = async (providerId: string): Promise<void> => {
    if (this.state.generationActive || this.state.savingCredential) throw new Error('生成期间请勿清除凭据');
    this.credentialIntentRevision += 1;
    this.publish({ savingCredential: true });
    try {
      this.invalidatePresetProbe(providerId);
      await deleteProviderSecret(this.deps.invoke, presetApiKeyRef(providerId));
      if (await hasProviderSecret(this.deps.invoke, presetApiKeyRef(providerId))) throw new Error('凭据清除后无法确认，请重试');
      this.presetKeyDrafts.delete(providerId);
      this.setPresetStatus(providerId, 'absent');
      this.publish({ credentialDraftRevision: this.state.credentialDraftRevision + 1 });
    } catch (cause) { this.setPresetStatus(providerId, 'error'); throw cause; }
    finally { this.publish({ savingCredential: false }); }
  };

  isPreparingGeneration = (): boolean => this.preparing;
  cancelPreparingGeneration = (): void => {
    if (!this.preparing) return;
    this.generationEpoch += 1;
    this.preparing = false;
    // 取消派发不等于撤销 native 凭据写入。写入返回前仍持有互斥锁，避免重试混用 Key。
    this.publish({ generationActive: this.state.generationActive });
  };
  withPreparedGeneration = async (run: (target: ResolvedDesktopAiTarget) => Promise<unknown>, constraint?: { executionLocation?: 'server'; serverPolicy?: 'fixed-default' }): Promise<void> => {
    if (this.state.generationActive) return;
    if (!this.overlayWritable) throw new Error('AI 配置尚未就绪');
    if (this.state.savingCredential) throw new Error('凭据正在保存，请稍后生成');
    if (this.saveConnectionInFlight) throw new Error('连接正在保存，请稍后生成');
    if (this.state.deletingConnection) throw new Error('连接正在删除，请稍后生成');
    // A page constraint changes this dispatch only, never the persisted ordinary preference.
    const selection = constraint?.executionLocation ? { ...this.state.selection, executionPreference: constraint.executionLocation } : this.state.selection;
    const fixedServer = constraint?.serverPolicy === 'fixed-default' && selection.executionPreference === 'server';
    if (!fixedServer && this.state.modelInputError && (!constraint?.executionLocation || this.state.selection.executionPreference === 'server')) throw new Error(this.state.modelInputError);
    const target = resolveDesktopAiTargetForState(this.state, selection, constraint?.serverPolicy);
    if (target.unavailableReason || !target.providerTarget) throw new Error(target.unavailableReason ?? '请选择供应商');
    const epoch = ++this.generationEpoch;
    this.preparing = true;
    this.publish({ generationActive: true });
    try {
      if (target.providerTarget.kind === 'preset') await this.persistPresetKey(target.providerTarget.providerId);
      if (epoch !== this.generationEpoch) return;
      this.preparing = false;
      await run(target);
    } finally {
      this.preparing = false;
      this.publish({ generationActive: false });
    }
  };

  hidePreset = (presetId: string): void => {
    if (!this.overlayWritable) return;
    if (this.overlay.hiddenPresetIds.includes(presetId)) return;
    this.commitOverlay((overlay) => ({
      ...overlay,
      hiddenPresetIds: [...overlay.hiddenPresetIds, presetId],
    }));
  };

  unhidePreset = (presetId: string): void => {
    this.commitOverlay((overlay) => ({
      ...overlay,
      hiddenPresetIds: overlay.hiddenPresetIds.filter((id) => id !== presetId),
    }));
  };

  restoreAllPresets = (): void => {
    this.commitOverlay((overlay) => ({ ...overlay, hiddenPresetIds: [] }));
  };

  /** 写入某连接+模型的生成覆盖；undefined 表示恢复默认（删除该模型条目）。 */
  setGenerationOverrides = (
    profileId: string,
    modelId: string,
    overrides: UserGenerationOverrides | undefined,
  ): void => {
    if (!this.overlayWritable) return;
    // null-prototype 字典：profileId/modelId 允许任意合法标识符（含 "__proto__"），
    // 直接往普通对象写 untrustedKey 会走原型 setter。computed key 的 {...} literal
    // 与 Object.assign 往 null-proto 目标写入均为 own-property 语义。
    this.commitOverlay((overlay) => {
      const next = Object.assign(
        Object.create(null) as Record<string, Record<string, UserGenerationOverrides>>,
        overlay.generationOverrides,
      );
      if (overrides === undefined) {
        const models = Object.assign(
          Object.create(null) as Record<string, UserGenerationOverrides>,
          next[profileId],
        );
        delete models[modelId];
        if (Object.keys(models).length === 0) {
          delete next[profileId];
        } else {
          next[profileId] = models;
        }
      } else {
        next[profileId] = Object.assign(
          Object.create(null) as Record<string, UserGenerationOverrides>,
          next[profileId],
          { [modelId]: overrides },
        );
      }
      return { ...overlay, generationOverrides: next };
    });
  };

  /** 写某连接的模型选择条目；entry 为 undefined 时删除整条（null-proto 字典）。 */
  private writeModelSelection(
    profileId: string,
    entry: DesktopProfileModelSelection | undefined,
  ): void {
    this.commitOverlay((overlay) => {
      const next = Object.assign(
        Object.create(null) as Record<string, DesktopProfileModelSelection>,
        overlay.modelsByProfileId,
      );
      if (entry === undefined) {
        delete next[profileId];
      } else {
        next[profileId] = entry;
      }
      return { ...overlay, modelsByProfileId: next };
    });
  }

  /**
   * 切换连接的当前模型（DESK-AIP-006）。
   * 只写选择偏好，不改 Profile 默认模型；选择保持显式值——之后默认模型被
   * 编辑改走属于「显式选择悬空」，由解析层提示重新选择而非静默跟进。
   * 未加载的 Profile 或不在候选清单里的模型一律不写入。
   */
  selectModel = (profileId: string, modelId: string): void => {
    if (!this.overlayWritable) return;
    const profile = this.state.profiles.find((item) => item.id === profileId);
    if (!profile) return;
    const entry = this.overlay.modelsByProfileId[profileId];
    const available = new Set([profile.modelId, ...(entry?.customModelIds ?? []), ...(entry?.inlineModelId ? [entry.inlineModelId] : [])]);
    if (!available.has(modelId)) return;
    this.writeModelSelection(profileId, {
      ...(modelId === entry?.inlineModelId ? { inlineModelId: modelId } : {}),
      customModelIds: entry?.customModelIds ?? [],
      selectedModelId: modelId,
    });
    this.publish({ modelInputError: null });
  };

  /**
   * 为连接补充自定义模型 ID（DESK-AIP-005 边界校验）。
   * 返回规范化后的模型 ID；非法/重复输入抛错，由 UI 展示。
   * 不自动切换当前模型——「添加模型」与「选它执行」是两个显式操作。
   */
  addCustomModel = (profileId: string, modelId: string): string => {
    if (!this.overlayWritable) {
      throw new Error('AI 配置当前不可写入');
    }
    const trimmed = modelId.trim();
    if (!ProviderModelIdSchema.safeParse(trimmed).success) {
      throw new Error('模型 ID 无效：需非空、不超过 200 字符且不含控制字符');
    }
    const profile = this.state.profiles.find((item) => item.id === profileId);
    const entry = this.overlay.modelsByProfileId[profileId];
    if (trimmed === profile?.modelId || (entry?.customModelIds ?? []).includes(trimmed)) {
      throw new Error('该模型已在当前连接的模型列表中');
    }
    this.writeModelSelection(profileId, {
      ...(entry?.inlineModelId === undefined ? {} : { inlineModelId: entry.inlineModelId }),
      ...(entry?.selectedModelId === undefined
        ? {}
        : { selectedModelId: entry.selectedModelId }),
      customModelIds: [...(entry?.customModelIds ?? []), trimmed],
    });
    return trimmed;
  };

  /**
   * 从连接的自定义模型清单移除一项。
   * 若它正是当前选中模型，选择保留为悬空值——解析层据此提示重新选择，
   * 绝不静默回落到默认模型（DESK-AIP-006）。该模型的生成覆盖同时保留：
   * 重新添加同名模型即恢复，不隐式清空参数。
   */
  removeCustomModel = (profileId: string, modelId: string): void => {
    if (!this.overlayWritable) return;
    const entry = this.overlay.modelsByProfileId[profileId];
    if (entry?.inlineModelId === modelId) {
      this.writeModelSelection(profileId, { selectedModelId: modelId, customModelIds: entry.customModelIds });
      return;
    }
    if (entry === undefined || !entry.customModelIds.includes(modelId)) return;
    const customModelIds = entry.customModelIds.filter((id) => id !== modelId);
    this.writeModelSelection(
      profileId,
      customModelIds.length === 0 && entry.selectedModelId === undefined && entry.inlineModelId === undefined
        ? undefined
        : {
            ...(entry.inlineModelId === undefined ? {} : { inlineModelId: entry.inlineModelId }),
            ...(entry.selectedModelId === undefined
              ? {}
              : { selectedModelId: entry.selectedModelId }),
            customModelIds,
          },
    );
  };

  /**
   * 保存连接草稿：`ProfileDraftError.field` 供 UI 定位失败字段。
   *
   * 编辑既有连接时保留编辑器不管理的字段：未提供新明文就沿用旧 `apiKeyRef`，
   * `createdAt` 与编辑器未暴露的 header/默认参数也不被静默清掉。
   *
   * 带新 Key 的保存走 **staged secretRef** 事务：
   *   validate(带新 ref 的候选) → set(新 ref, 明文) → save(候选)
   *   ├─ 失败且读回落盘记录确认不是本次候选：删除新 ref 回滚，
   *     旧 Profile + 旧凭据完全不受影响；
   *   ├─ 失败但读回的落盘记录就是本次候选：写入实际已生效（响应回程
   *     丢失），按成功收尾；
   *   ├─ 失败且落盘核验读不到记录：保守保留 staged ref——盲删可能让已
   *     落盘 Profile 指向不存在的凭据；
   *   └─ 成功：删除旧 ref。
   * 若直接往旧 `apiKeyRef` 写新 Key，`save_provider_profile` 失败会让旧 Profile
   * 静默开始使用新凭据；staged ref 即使回滚清理也失败，最多只留下一个没有任何
   * Profile 引用的孤儿 secret。ref 不拼长 profileId，避免撞 256 字符上限。
   */
  /**
   * native 记录核验：该 Profile 是否已保存可读（存在性探针）。
   * 只回答「有没有」，不回答「是不是本次提交的版本」——编辑既有连接失败时
   * 旧版本仍在，存在性核验不能用作保存结果的判定（会误报已保存）。
   * 保存核验请用 `isSubmittedProfilePersisted`。
   */
  isProfilePersisted = async (profileId: string): Promise<boolean> => {
    const profile = await getProviderProfile(this.deps.invoke, profileId).catch(() => null);
    return profile !== null;
  };

  /**
   * 提交核验：native 落盘的记录是否就是本次提交的候选版本（D5.1-AIP-r1-r1）。
   * 按完整文档内容比较（规范序列化，与字段序无关）——`updatedAt` 与 staged
   * `apiKeyRef` 随每次提交刷新，任一不同即表示落盘的不是本次候选。
   */
  isSubmittedProfilePersisted = async (
    candidate: DirectProviderProfileV1,
  ): Promise<boolean> => {
    const persisted = await getProviderProfile(this.deps.invoke, candidate.id).catch(
      () => null,
    );
    return persisted !== null && canonicalJson(persisted) === canonicalJson(candidate);
  };

  /** 入口级单飞互斥（r1-B）：同一时刻只允许一个保存事务。 */
  private saveConnectionInFlight: {
    profileId: string;
    promise: Promise<DesktopSaveConnectionResult>;
  } | null = null;

  saveConnection = (draft: ProfileDraft): Promise<DesktopSaveConnectionResult> => {
    if (this.state.deletingConnection) return Promise.reject(new Error('连接正在删除，请稍后保存'));
    if (this.state.generationActive || this.state.savingCredential) return Promise.reject(new Error('生成期间请勿更换连接或凭据'));
    const inFlight = this.saveConnectionInFlight;
    if (inFlight !== null) {
      if (inFlight.profileId === draft.id) {
        // 同一候选 ID 的重复提交（双击/渲染内重入）幂等复用进行中的事务。
        return inFlight.promise;
      }
      // 不同草稿撞进同一事务窗口属于竞态：立即拒绝，在前一个完成后重试，
      // 不让两个连接互相等待或误报对方的结果。
      return Promise.reject(
        new ProfileDraftError('id', '另一个连接正在保存中，请稍后重试'),
      );
    }
    const promise = this.saveConnectionInner(draft).finally(() => {
      this.saveConnectionInFlight = null;
    });
    this.saveConnectionInFlight = { profileId: draft.id, promise };
    return promise;
  };

  private saveConnectionInner = async (
    draft: ProfileDraft,
  ): Promise<DesktopSaveConnectionResult> => {
    this.publish({ savingConnection: true });
    try {
      // `system` 保留给「使用系统默认配置」通道的生成覆盖 scope；
      // 同名 Profile 会在 generationOverrides 里与系统通道撞名。
      if (draft.id.trim() === DESKTOP_SYSTEM_OVERRIDES_SCOPE) {
        throw new ProfileDraftError('id', '该标识已被系统默认配置保留，请换一个连接 ID');
      }
      const existing = this.state.profiles.find((item) => item.id === draft.id);
      // 编辑器 capability 独立于执行 capability：简化编辑器只表达
      // Chat Completions / Responses / Messages / GenerateContent，其他 adapter 的旧 Profile 只读展示，不得借保存把
      // adapter 静默改写（DESK-ONLINE-003/004）。
      if (existing && !DESKTOP_EDITABLE_PROFILE_ADAPTERS.has(existing.adapter)) {
        throw new ProfileDraftError(
          'adapter',
          `当前版本的连接编辑器仅支持 openai-compatible / openai-responses / anthropic / google；该连接为 ${existing.adapter}`,
        );
      }

      const built = buildProfile(draft, this.deps.now, existing);
      const plaintextApiKey = normalizeProviderApiKeyDraft(draft.apiKey);
      const clearApiKey = draft.clearApiKey === true;
      if (clearApiKey && plaintextApiKey !== undefined) {
        throw new ProfileDraftError('apiKey', '清除凭据与更换凭据不能同时生效');
      }
      const stagedApiKeyRef =
        plaintextApiKey !== undefined ? `provider-key:${crypto.randomUUID()}` : undefined;

      const transport = (() => {
        const rest = { ...(existing?.transport ?? {}) };
        delete rest.allowPublicHttp;
        const merged = draft.allowPublicHttp === true
          ? { ...rest, allowPublicHttp: true as const }
          : rest;
        return Object.keys(merged).length > 0 ? merged : undefined;
      })();
      let profile: DirectProviderProfileV1 = existing
        ? {
            ...existing,
            name: built.name,
            baseUrl: built.baseUrl,
            modelId: built.modelId,
            adapter: built.adapter,
            transport,
            apiKeyRef: stagedApiKeyRef ?? existing.apiKeyRef,
            updatedAt: built.updatedAt,
          }
        : stagedApiKeyRef !== undefined
          ? { ...built, apiKeyRef: stagedApiKeyRef }
          : built;
      if (clearApiKey) {
        // 清除语义：Profile 不再携带凭据引用；旧凭据在落盘成功后由下方孤儿清理删除。
        const { apiKeyRef: _cleared, ...rest } = profile;
        profile = rest;
      }

      try {
        // Profile 先过 native 校验（含投影回显）再写凭据：校验失败不动凭据。
        // 用 schema 归一后的 `validated` 作候选——落盘的就是这份文档，后续
        // 核验按它比对（未归一的对象若携带 schema 外字段会让比对误报不一致）。
        profile = await validateProviderExecutionProfile(this.deps.invoke, profile);
        if (stagedApiKeyRef !== undefined && plaintextApiKey !== undefined) {
          await setProviderSecret(this.deps.invoke, stagedApiKeyRef, plaintextApiKey);
        }
        await saveProviderProfile(this.deps.invoke, profile);
      } catch (cause) {
        // 提交结果不确定（IPC 报错不代表写入未发生）：先读回落盘记录再决定。
        const landed = await getProviderProfile(this.deps.invoke, profile.id).then(
          (doc) => ({ ok: true as const, doc }),
          () => ({ ok: false as const, doc: null }),
        );
        const committed =
          landed.ok &&
          landed.doc !== null &&
          canonicalJson(landed.doc) === canonicalJson(profile);
        if (!committed) {
          // 明确读到旧版本或缺失 → staged ref 没有引用方，删除完成回滚；
          // 核验本身失败（landed.ok === false）时保守保留——盲删可能让已
          // 落盘 Profile 指向不存在的凭据，孤儿 secret 至多浪费一条不可达记录。
          if (stagedApiKeyRef !== undefined && landed.ok) {
            await deleteProviderSecret(this.deps.invoke, stagedApiKeyRef).catch(() => undefined);
          }
          throw new DesktopSaveConnectionCommitError(profile, cause);
        }
        // 读回的记录逐字段等于本次候选——写入实际生效，错误发生在响应回程；
        // staged ref 已被该 Profile 引用，落入下方成功路径照常收尾。
      }
      // 提交核验：按本次候选的完整文档比对，而不是只查同 ID 存在性——
      // 编辑既有连接失败时旧版本仍在，存在性核验会把失败误报成已保存。
      // 不做激活——「记住/启用这条连接」是调用方经 `activateConnection` 的
      // 显式操作（r1-B：编辑保存不得偷改当前选择）。
      const persisted = await this.isSubmittedProfilePersisted(profile);
      this.invalidateProfilesRefresh();
      await this.refreshProfiles();
      if (persisted && existing?.apiKeyRef !== undefined && existing.apiKeyRef !== profile.apiKeyRef) {
        // 写 Key 的 IPC 已完成原生读回核验，Profile 确认后旧凭据才成为孤儿。
        await deleteProviderSecret(this.deps.invoke, existing.apiKeyRef).catch(() => undefined);
      }
      return { profileId: profile.id, persisted };
    } finally {
      this.publish({ savingConnection: false });
    }
  };

  /**
   * 删除连接及其凭据，并显式解除 overlay 里的引用。
   *
   * - 凭据按被删 Profile 实际记录的 `apiKeyRef` 删除；推导 ref 对旧数据可能不准。
   * - `secretHeaderRefs` 未来可能引入共享语义，不随 Profile 盲删。
   * - 删除当前正在使用的连接时显式清掉 `clientConnectionId`，不自动换供应商
   *   （DESK-ONLINE-002）。Profile 是索引、凭据是内容；孤儿凭据比悬空 Profile 安全。
   */
  private deleteConnectionInFlight: { profileId: string; promise: Promise<void> } | null = null;

  deleteConnection = (profileId: string): Promise<void> => {
    const inFlight = this.deleteConnectionInFlight;
    if (inFlight) {
      return inFlight.profileId === profileId
        ? inFlight.promise
        : Promise.reject(new Error('另一个连接正在删除中，请稍后重试'));
    }
    if (this.state.generationActive || this.state.savingCredential) return Promise.reject(new Error('生成期间请勿删除连接'));
    if (this.saveConnectionInFlight || this.state.savingConnection) return Promise.reject(new Error('连接正在保存，请稍后删除'));
    const promise = this.deleteConnectionInner(profileId).finally(() => {
      this.deleteConnectionInFlight = null;
      this.publish({ deletingConnection: false });
    });
    this.deleteConnectionInFlight = { profileId, promise };
    return promise;
  };

  private deleteConnectionInner = async (profileId: string): Promise<void> => {
    // 先同步上锁；native 删除、旧凭据清理及刷新未全部返回前，保存/生成不得进入。
    this.publish({ deletingConnection: true });
    const existing =
      this.state.profiles.find((item) => item.id === profileId) ??
      (await getProviderProfile(this.deps.invoke, profileId).catch(() => null));

    await deleteProviderProfile(this.deps.invoke, profileId);
    // Native 已确认删除：立即移除可编辑缓存，不依赖后续可能失败的列表读取。
    // 同时拦下删除前已读到旧文档、仍在等待凭据探测的 refresh。
    this.invalidateProfilesRefresh();
    const secretStatus = { ...this.state.secretStatus };
    delete secretStatus[profileId];
    this.publish({ profiles: this.state.profiles.filter((profile) => profile.id !== profileId), secretStatus });
    if (existing?.apiKeyRef !== undefined) {
      await deleteProviderSecret(this.deps.invoke, existing.apiKeyRef).catch(() => undefined);
    }

    if (selectedProviderTarget({ ...this.overlay.selection, executionPreference: 'client' })?.kind === 'custom' && this.state.selection.clientConnectionId === profileId) {
      this.commitOverlay((overlay) => ({
        ...overlay,
        selection: { ...overlay.selection, clientConnectionId: null, clientTarget: null },
      }));
    }
    await this.refreshProfiles();
  };
}

export { ProfileDraftError, type ProfileDraft };
