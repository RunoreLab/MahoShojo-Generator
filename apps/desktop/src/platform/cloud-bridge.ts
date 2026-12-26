import { Channel } from '@tauri-apps/api/core';
import {
  DesktopCloudCachedAccountSchema,
  DesktopCloudErrorCodeSchema,
  DesktopCloudLoginBeginResponseSchema,
  DesktopCloudLoginOutcomeSchema,
  DesktopCloudMeProfileSchema,
  DesktopCloudSaveAvatarRequestSchema,
  DesktopCloudSaveAvatarResultSchema,
  DesktopCloudClearAvatarRequestSchema,
  DesktopCloudClearAvatarResultSchema,
  DesktopCloudSaveSignatureRequestSchema,
  DesktopCloudSaveSignatureResultSchema,
  DesktopCloudOnlineStatusSchema,
  DesktopCloudSessionStatusSchema,
  DesktopCloudSignOutResultSchema,
  DesktopHostedGenerateRequestSchema,
  DesktopHostedJsonRequestSchema,
  DesktopHostedJsonResponseSchema,
  HostedGenerationEventNameSchema,
  HostedGenerationEventSchema,
  DesktopTavernStreamMarkdownSchema,
  DesktopTavernStreamErrorSchema,
  classifyDesktopTavernStreamFailure,
} from '@mahoshojo/contracts/desktop-cloud';
import type {
  DesktopCloudCachedAccount,
  DesktopCloudErrorCode,
  DesktopCloudLoginBeginResponse,
  DesktopCloudLoginOutcome,
  DesktopCloudMeProfile,
  DesktopCloudSaveAvatarRequest,
  DesktopCloudSaveAvatarResult,
  DesktopCloudClearAvatarRequest,
  DesktopCloudClearAvatarResult,
  DesktopCloudSaveSignatureRequest,
  DesktopCloudSaveSignatureResult,
  DesktopCloudOnlineStatus,
  DesktopCloudSessionStatus,
  DesktopCloudSignOutResult,
  DesktopHostedGenerateRequest,
  DesktopHostedJsonRequest,
  DesktopHostedJsonResponse,
  HostedGenerationEvent,
  DesktopTavernStreamFailurePhase,
} from '@mahoshojo/contracts/desktop-cloud';

import { TavernCompletionDoneSchema } from '@mahoshojo/contracts/tavern-completion';

import { DesktopBridgeError } from './desktop-bridge';

/**
 * 项目服务云通路的 renderer 侧薄桥（D5.0c，`DESK-090..094`）。
 *
 * 只暴露固定窄命令；所有返回都过 `desktop-cloud` 契约 schema——IPC 边界上的
 * 非法载荷直接变成 `DesktopCloudError('invalid-response')`，而不是被 UI 信任。
 * 会话 cookie、grant code、PKCE verifier 从定义上就不存在于这些类型里。
 */

export const CLOUD_LOGIN_BEGIN_COMMAND = 'cloud_login_begin' as const;
export const CLOUD_LOGIN_AWAIT_COMMAND = 'cloud_login_await' as const;
export const CLOUD_LOGIN_CANCEL_COMMAND = 'cloud_login_cancel' as const;
export const CLOUD_CACHED_ACCOUNT_COMMAND = 'cloud_cached_account' as const;
export const CLOUD_ME_PROFILE_COMMAND = 'cloud_me_profile' as const;
export const CLOUD_SAVE_ME_PROFILE_SIGNATURE_COMMAND = 'cloud_save_me_profile_signature' as const;
export const CLOUD_SAVE_ME_PROFILE_AVATAR_COMMAND = 'cloud_save_me_profile_avatar' as const;
export const CLOUD_CLEAR_ME_PROFILE_AVATAR_COMMAND = 'cloud_clear_me_profile_avatar' as const;
export const CLOUD_AUTH_STATUS_COMMAND = 'cloud_auth_status' as const;
export const CLOUD_SIGN_OUT_COMMAND = 'cloud_sign_out' as const;
export const CLOUD_ONLINE_STATUS_COMMAND = 'cloud_online_status' as const;
export const STREAM_HOSTED_AI_COMMAND = 'stream_hosted_ai' as const;
export const HOSTED_AI_REQUEST_COMMAND = 'hosted_ai_request' as const;
export const CANCEL_HOSTED_AI_COMMAND = 'cancel_hosted_ai' as const;

export interface InvokeFn {
  (command: string, args?: Record<string, unknown>): Promise<unknown>;
}

export class DesktopCloudError extends Error {
  readonly command: string;
  readonly code: DesktopCloudErrorCode | 'bridge-invalid';

  constructor(command: string, code: DesktopCloudErrorCode | 'bridge-invalid', message: string) {
    super(message);
    this.name = 'DesktopCloudError';
    this.command = command;
    this.code = code;
  }
}

/** Tavern 本地诊断；phase 不进入 IPC，也不改变其他 Hosted 路由的错误语义。 */
export class DesktopTavernStreamError extends DesktopCloudError {
  readonly phase: DesktopTavernStreamFailurePhase;

  constructor(error: DesktopCloudError, phase: DesktopTavernStreamFailurePhase, cause?: unknown) {
    super(error.command, error.code, error.message);
    this.name = 'DesktopTavernStreamError';
    this.phase = phase;
    this.cause = cause;
  }
}

export const toCloudError = (command: string, cause: unknown): DesktopCloudError => {
  if (
    cause !== null
    && typeof cause === 'object'
    && typeof (cause as { code?: unknown }).code === 'string'
    && typeof (cause as { message?: unknown }).message === 'string'
  ) {
    const { code, message } = cause as { code: string; message: string };
    // 错误码以共享 contract 为唯一事实源，不再手抄列表；未知 code 归一为
    // internal-error，已声明的 code（invalid-request 等）原样透出。
    const parsedCode = DesktopCloudErrorCodeSchema.safeParse(code);
    return new DesktopCloudError(
      command,
      parsedCode.success ? parsedCode.data : 'internal-error',
      message,
    );
  }
  if (cause instanceof Error) {
    return new DesktopCloudError(command, 'internal-error', cause.message);
  }
  return new DesktopCloudError(command, 'internal-error', 'cloud command failed');
};

const parseResult = <T>(
  command: string,
  schema: { safeParse: (value: unknown) => { success: boolean; data?: T } },
  raw: unknown,
): T => {
  const parsed = schema.safeParse(raw);
  if (!parsed.success || parsed.data === undefined) {
    throw new DesktopCloudError(
      command,
      'bridge-invalid',
      `native 返回不符合 desktop-cloud 契约的载荷（${command}）`,
    );
  }
  return parsed.data;
};

/** 开始一次登录：native 打开系统浏览器授权页并返回 flowId 与授权 URL（手动备用）。 */
export const beginCloudLogin = async (
  invoke: InvokeFn,
): Promise<DesktopCloudLoginBeginResponse> => {
  let raw: unknown;
  try {
    raw = await invoke(CLOUD_LOGIN_BEGIN_COMMAND);
  } catch (cause) {
    throw toCloudError(CLOUD_LOGIN_BEGIN_COMMAND, cause);
  }
  return parseResult(
    CLOUD_LOGIN_BEGIN_COMMAND,
    DesktopCloudLoginBeginResponseSchema,
    raw,
  );
};

/**
 * 等待登录流程完成。返回值是**结果**而不是异常：failed/cancelled 是正常终态，
 * 只有 IPC/契约级异常才抛 `DesktopCloudError`。
 */
export const awaitCloudLogin = async (
  invoke: InvokeFn,
  flowId: string,
): Promise<DesktopCloudLoginOutcome> => {
  let raw: unknown;
  try {
    raw = await invoke(CLOUD_LOGIN_AWAIT_COMMAND, { flowId });
  } catch (cause) {
    throw toCloudError(CLOUD_LOGIN_AWAIT_COMMAND, cause);
  }
  return parseResult(CLOUD_LOGIN_AWAIT_COMMAND, DesktopCloudLoginOutcomeSchema, raw);
};

/** 取消进行中的登录流程；返回是否确有一个流程被取消。 */
export const cancelCloudLogin = async (
  invoke: InvokeFn,
  flowId: string,
): Promise<boolean> => {
  let raw: unknown;
  try {
    raw = await invoke(CLOUD_LOGIN_CANCEL_COMMAND, { flowId });
  } catch (cause) {
    throw toCloudError(CLOUD_LOGIN_CANCEL_COMMAND, cause);
  }
  if (typeof raw !== 'boolean') {
    throw new DesktopBridgeError(CLOUD_LOGIN_CANCEL_COMMAND, 'cancel result must be a boolean');
  }
  return raw;
};

/**
 * 读取本机凭据存储中的账号摘要（未经服务端确认）。零网络、零凭据——返回
 * `null` 即本机没有已保存账号，此时 `cloud_auth_status` 也只可能是
 * signed-out，不需要再问服务端。
 */
export const readCachedCloudAccount = async (
  invoke: InvokeFn,
): Promise<DesktopCloudCachedAccount | null> => {
  let raw: unknown;
  try {
    raw = await invoke(CLOUD_CACHED_ACCOUNT_COMMAND);
  } catch (cause) {
    throw toCloudError(CLOUD_CACHED_ACCOUNT_COMMAND, cause);
  }
  return parseResult(
    CLOUD_CACHED_ACCOUNT_COMMAND,
    DesktopCloudCachedAccountSchema.nullable(),
    raw,
  );
};

/**
 * 读取当前会话账号的资料投影（`/api/me/profile` 固定路由——native 注入会话
 * cookie，renderer 拿不到 URL/method/凭据）。无会话返回 `not-authenticated`
 * 错误；头像只允许 `data:image/webp;base64,` data URL（与服务端产出
 * 一致），其余形状桥层一律拦下；`userId` 供调用方做 stale-response fence。
 */
export const readMyProfile = async (invoke: InvokeFn): Promise<DesktopCloudMeProfile> => {
  let raw: unknown;
  try {
    raw = await invoke(CLOUD_ME_PROFILE_COMMAND);
  } catch (cause) {
    throw toCloudError(CLOUD_ME_PROFILE_COMMAND, cause);
  }
  return parseResult(CLOUD_ME_PROFILE_COMMAND, DesktopCloudMeProfileSchema, raw);
};

/** 固定单次 invoke；头像成功值仅来自 Native 确认，不自动重试。 */
export const saveMyProfileAvatar = async (
  invoke: InvokeFn, request: DesktopCloudSaveAvatarRequest,
): Promise<DesktopCloudSaveAvatarResult> => {
  const parsed = DesktopCloudSaveAvatarRequestSchema.parse(request);
  let raw: unknown;
  try { raw = await invoke(CLOUD_SAVE_ME_PROFILE_AVATAR_COMMAND, { request: parsed }); }
  catch (cause) { throw toCloudError(CLOUD_SAVE_ME_PROFILE_AVATAR_COMMAND, cause); }
  const result = parseResult(CLOUD_SAVE_ME_PROFILE_AVATAR_COMMAND, DesktopCloudSaveAvatarResultSchema, raw);
  if (result.userId !== parsed.expectedUserId) throw new DesktopCloudError(
    CLOUD_SAVE_ME_PROFILE_AVATAR_COMMAND, 'bridge-invalid', 'native 返回的头像不属于本次请求账号',
  );
  return result;
};
export const clearMyProfileAvatar = async (
  invoke: InvokeFn, request: DesktopCloudClearAvatarRequest,
): Promise<DesktopCloudClearAvatarResult> => {
  const parsed = DesktopCloudClearAvatarRequestSchema.parse(request);
  let raw: unknown;
  try { raw = await invoke(CLOUD_CLEAR_ME_PROFILE_AVATAR_COMMAND, { request: parsed }); }
  catch (cause) { throw toCloudError(CLOUD_CLEAR_ME_PROFILE_AVATAR_COMMAND, cause); }
  const result = parseResult(CLOUD_CLEAR_ME_PROFILE_AVATAR_COMMAND, DesktopCloudClearAvatarResultSchema, raw);
  if (result.userId !== parsed.expectedUserId) throw new DesktopCloudError(
    CLOUD_CLEAR_ME_PROFILE_AVATAR_COMMAND, 'bridge-invalid', 'native 返回的头像不属于本次请求账号',
  );
  return result;
};

/**
 * 显式保存当前账号的个性签名。仅一次 invoke，不重试写入；成功只认服务端
 * 确认的 signature，调用方仍须以账号 + 会话 epoch 屏蔽迟到结果。
 */
export const saveMyProfileSignature = async (
  invoke: InvokeFn,
  request: DesktopCloudSaveSignatureRequest,
): Promise<DesktopCloudSaveSignatureResult> => {
  const parsedRequest = DesktopCloudSaveSignatureRequestSchema.parse(request);
  let raw: unknown;
  try {
    raw = await invoke(CLOUD_SAVE_ME_PROFILE_SIGNATURE_COMMAND, { request: parsedRequest });
  } catch (cause) {
    throw toCloudError(CLOUD_SAVE_ME_PROFILE_SIGNATURE_COMMAND, cause);
  }
  const result = parseResult(
    CLOUD_SAVE_ME_PROFILE_SIGNATURE_COMMAND,
    DesktopCloudSaveSignatureResultSchema,
    raw,
  );
  if (result.userId !== parsedRequest.expectedUserId) {
    throw new DesktopCloudError(
      CLOUD_SAVE_ME_PROFILE_SIGNATURE_COMMAND,
      'bridge-invalid',
      'native 返回的个性签名不属于本次请求账号',
    );
  }
  return result;
};

/** 查询账号会话状态（含服务端确认；unreachable 不代表已注销）。 */
export const readCloudAuthStatus = async (
  invoke: InvokeFn,
): Promise<DesktopCloudSessionStatus> => {
  let raw: unknown;
  try {
    raw = await invoke(CLOUD_AUTH_STATUS_COMMAND);
  } catch (cause) {
    throw toCloudError(CLOUD_AUTH_STATUS_COMMAND, cause);
  }
  return parseResult(CLOUD_AUTH_STATUS_COMMAND, DesktopCloudSessionStatusSchema, raw);
};

/** 登出：仅删除仍属本次退出的本地凭据；身份已变化时返回 state-mismatch；`revoked` 反映服务端会话是否同步作废。 */
export const signOutCloud = async (
  invoke: InvokeFn,
): Promise<DesktopCloudSignOutResult> => {
  let raw: unknown;
  try {
    raw = await invoke(CLOUD_SIGN_OUT_COMMAND);
  } catch (cause) {
    throw toCloudError(CLOUD_SIGN_OUT_COMMAND, cause);
  }
  return parseResult(CLOUD_SIGN_OUT_COMMAND, DesktopCloudSignOutResultSchema, raw);
};

/** 主动检查项目连接、hosted 契约版本和本机凭据读取状态。 */
export const probeCloudOnlineStatus = async (
  invoke: InvokeFn,
): Promise<DesktopCloudOnlineStatus> => {
  let raw: unknown;
  try {
    raw = await invoke(CLOUD_ONLINE_STATUS_COMMAND);
  } catch (cause) {
    throw toCloudError(CLOUD_ONLINE_STATUS_COMMAND, cause);
  }
  return parseResult(CLOUD_ONLINE_STATUS_COMMAND, DesktopCloudOnlineStatusSchema, raw);
};

/** Channel 的最小结构。Tauri 的 `Channel` 满足它。 */
export interface HostedAiChannel {
  onmessage?: (event: HostedGenerationEvent) => void;
}

export interface StreamHostedAiOptions {
  /** Channel 工厂，默认使用 Tauri 的 `Channel`；测试可注入替身（同 direct-ai-bridge）。 */
  createChannel?: () => HostedAiChannel;
}

/** Tavern 独立事件门禁：首个终态锁定，invoke 完成自身不构成完成证据。 */
const streamTavernHostedAi = (
  invoke: InvokeFn,
  request: DesktopHostedGenerateRequest,
  onEvent: (event: HostedGenerationEvent) => void,
  channel: HostedAiChannel,
): Promise<void> => {
  let observedEvent = false;
  let terminal = false;
  let settled = false;
  let bridgeFailure: DesktopTavernStreamError | undefined;
  const failBridge = (): DesktopTavernStreamError => {
    bridgeFailure ??= new DesktopTavernStreamError(
      new DesktopCloudError(STREAM_HOSTED_AI_COMMAND, 'bridge-invalid', 'native 酒馆生成流缺少合法终态或推送了契约外事件'),
      classifyDesktopTavernStreamFailure({ source: 'bridge-invalid', observedEvent, code: 'bridge-invalid' }),
    );
    terminal = true;
    onEvent({ event: 'error', data: { ok: false, error: bridgeFailure.message, code: 'bridge-invalid' } });
    return bridgeFailure;
  };
  channel.onmessage = (raw) => {
    if (terminal || settled) return;
    observedEvent = true;
    // 未知扩展事件不进入正文或 UI；但收到它仍是不可倒退的派发证据。
    if (raw !== null && typeof raw === 'object' && typeof raw.event === 'string'
      && !HostedGenerationEventNameSchema.safeParse(raw.event).success) return;
    const parsed = HostedGenerationEventSchema.safeParse(raw);
    if (!parsed.success) { failBridge(); return; }
    const event = parsed.data;
    const payloadValid = event.event === 'markdown'
      ? DesktopTavernStreamMarkdownSchema.safeParse(event.data).success
      : event.event === 'done'
        ? TavernCompletionDoneSchema.safeParse(event.data).success
        : event.event === 'error'
          ? DesktopTavernStreamErrorSchema.safeParse(event.data).success
          : true;
    if (!payloadValid) { failBridge(); return; }
    terminal = event.event === 'done' || event.event === 'error';
    onEvent(event);
  };
  // 首次 invoke 必须立即提交，避免桥自身的 microtask 延迟让同一 turn 的取消先发送。
  return (async () => {
    try {
      await invoke(STREAM_HOSTED_AI_COMMAND, { request, onEvent: channel });
    } catch (cause: unknown) {
      settled = true;
      if (bridgeFailure) throw bridgeFailure;
      const error = toCloudError(STREAM_HOSTED_AI_COMMAND, cause);
      throw new DesktopTavernStreamError(error, classifyDesktopTavernStreamFailure({
        source: 'invoke-rejection', observedEvent, code: error.code,
      }), cause);
    }
    settled = true;
    if (bridgeFailure) throw bridgeFailure;
    if (!terminal) throw failBridge();
  })();
};

/**
 * 打开一次 hosted 生成流（当前只开放系统默认通道）。
 *
 * renderer 只给「路由标识 + 非秘密业务载荷」：endpoint、会话 cookie 与凭据注入
 * 全部在 native 侧；服务器 BYOK 在 native Provider 绑定落地前没有 IPC 通道
 * （DESK-093）。事件经 `HostedGenerationEventSchema` 过滤——未知名/非法载荷的
 * 事件不进入 UI，统一投影为一个 bridge-invalid error 事件。Tavern 另外要求
 * 严格正文/完成证据与唯一终态；未知扩展事件只在该路由忽略。
 */
export const streamHostedAi = (
  invoke: InvokeFn,
  request: DesktopHostedGenerateRequest,
  onEvent: (event: HostedGenerationEvent) => void,
  options?: StreamHostedAiOptions,
): Promise<void> => {
  const validated = DesktopHostedGenerateRequestSchema.safeParse(request);
  if (!validated.success) {
    if (request?.routeId === 'tavern-convert-stream') {
      return Promise.reject(new DesktopTavernStreamError(
        new DesktopCloudError(STREAM_HOSTED_AI_COMMAND, 'invalid-request', '酒馆转换请求不符合 desktop-cloud 契约'),
        classifyDesktopTavernStreamFailure({ source: 'local-validation', observedEvent: false }),
        validated.error,
      ));
    }
    throw validated.error;
  }
  const parsedRequest = validated.data;
  const channel = (options?.createChannel ?? (() => new Channel<HostedGenerationEvent>()))();
  if (parsedRequest.routeId === 'tavern-convert-stream') {
    return streamTavernHostedAi(invoke, parsedRequest, onEvent, channel);
  }
  channel.onmessage = (raw) => {
    const parsed = HostedGenerationEventSchema.safeParse(raw);
    onEvent(
      parsed.success
        ? parsed.data
        : {
            event: 'error',
            data: { ok: false, code: 'bridge-invalid', message: 'native 推送了契约外事件' },
          },
    );
  };

  return invoke(STREAM_HOSTED_AI_COMMAND, {
    request: parsedRequest,
    onEvent: channel,
  })
    .then(() => undefined)
    .catch((cause: unknown) => {
      throw toCloudError(STREAM_HOSTED_AI_COMMAND, cause);
    });
};

/**
 * 发起一次 hosted 非流式 JSON 生成（D5.1a，`/details` 双执行的服务器非流式
 * 通路）。与 `streamHostedAi` 同一套窄边界：renderer 只给路由标识 + 非秘密
 * 业务载荷；native 返回「HTTP 状态 + JSON 正文」透传——`{data, aiMeta}`
 * 解包、`{error, retryAfterSeconds}` 诊断与签名识别在调用方完成。
 * 取消走 `cancelHostedAi`（同一 RequestRegistry）。
 */
export const hostedAiRequest = async (
  invoke: InvokeFn,
  request: DesktopHostedJsonRequest,
): Promise<DesktopHostedJsonResponse> => {
  const parsedRequest = DesktopHostedJsonRequestSchema.parse(request);
  let raw: unknown;
  try {
    raw = await invoke(HOSTED_AI_REQUEST_COMMAND, { request: parsedRequest });
  } catch (cause) {
    throw toCloudError(HOSTED_AI_REQUEST_COMMAND, cause);
  }
  return parseResult(HOSTED_AI_REQUEST_COMMAND, DesktopHostedJsonResponseSchema, raw);
};

/** 取消一次在途 hosted 生成；返回是否确有请求被取消。 */
export const cancelHostedAi = async (
  invoke: InvokeFn,
  requestId: string,
): Promise<boolean> => {
  let raw: unknown;
  try {
    raw = await invoke(CANCEL_HOSTED_AI_COMMAND, { requestId });
  } catch (cause) {
    throw toCloudError(CANCEL_HOSTED_AI_COMMAND, cause);
  }
  if (typeof raw !== 'boolean') {
    throw new DesktopBridgeError(CANCEL_HOSTED_AI_COMMAND, 'cancel result must be a boolean');
  }
  return raw;
};
