import { mobile, MobileError } from './bridge';
import { readDirectTimeout } from './direct-timeout';

export type DirectMessage = { role: 'system' | 'user' | 'assistant'; content: string };
export interface DirectProfile {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  hasKey: boolean;
  keyUnavailable?: true;
  allowPublicHttp: boolean;
}

export function isDirectId(raw: unknown): raw is string {
  return typeof raw === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(raw);
}

function invalid(): never {
  throw new MobileError('直连状态异常，请先查看最近一次生成。系统不会自动重发。');
}

export function parseProfile(value: unknown): DirectProfile {
  if (!value || typeof value !== 'object') invalid();
  const { id, name, baseUrl, model, hasKey, allowPublicHttp, keyUnavailable } = value as Record<string, unknown>;
  if (!isDirectId(id) || typeof name !== 'string' || !name || typeof model !== 'string' || !model ||
      typeof baseUrl !== 'string' || !/^https?:\/\//.test(baseUrl) ||
      typeof hasKey !== 'boolean' || typeof allowPublicHttp !== 'boolean') invalid();
  if (keyUnavailable !== undefined && (keyUnavailable !== true || hasKey)) invalid();
  return { id, name, baseUrl, model, hasKey, allowPublicHttp, ...(keyUnavailable ? { keyUnavailable: true as const } : {}) };
}

export async function readProfile() {
  const { profile } = await mobile('directProfile');
  return profile === null ? null : parseProfile(profile);
}

export async function saveProfile(input: Omit<DirectProfile, 'id' | 'hasKey' | 'keyUnavailable'> & { apiKey: string }) {
  const { profile } = await mobile('directSave', input);
  return parseProfile(profile);
}

export async function removeProfile(profileId: string) {
  if ((await mobile('directDelete', { profileId })).profile !== null) invalid();
}

export async function currentRequest() {
  const { requestId } = await mobile('directCurrent');
  if (requestId !== null && !isDirectId(requestId)) invalid();
  return requestId;
}

export async function pendingDirectCount(): Promise<number> {
  const { count } = await mobile('directPending');
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) invalid();
  return count;
}

export async function acknowledgePendingDirect(count: number) {
  if (!Number.isSafeInteger(count) || count < 1) invalid();
  if ((await mobile('directAcknowledge', { count })).count !== 0) invalid();
}

export async function cancelDirect(requestId: string) {
  if ((await mobile('directCancel', { requestId })).requestId !== requestId) invalid();
}

const interrupted = () => new DOMException('已停止生成。', 'AbortError');

function nextPoll(signal: AbortSignal) {
  return new Promise<void>(resolve => {
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    const timer = setTimeout(done, 120);
    signal.addEventListener('abort', done, { once: true });
    if (signal.aborted) done();
  });
}

// 查看已有请求只按 UTF-16 游标取回内存中的结果。离开查看页不会触发取消或重新派发。
export async function followDirect(
  requestId: string, signal: AbortSignal, onText?: (chunk: string) => void, onWait?: (notice: string) => void,
) {
  let text = '';
  // 只根据本次查看收到的正文判断。空轮询与心跳不代表新增正文，也不能据此判定断网或停止请求。
  let lastProgress = performance.now();
  let waiting = false;
  try {
    for (;;) {
      if (signal.aborted) throw interrupted();
      const frame = await mobile('directPoll', { requestId, offset: text.length });
      if (signal.aborted) throw interrupted();
      if (frame.requestId !== requestId || typeof frame.text !== 'string' ||
          frame.text.length > 16384 || text.length + frame.text.length > 4 * 1024 * 1024 ||
          !['running', 'completed', 'cancelled', 'failed'].includes(String(frame.status))) invalid();
      if (frame.text) {
        lastProgress = performance.now();
        text += frame.text;
        onText?.(frame.text);
      }
      if (frame.status === 'completed') {
        if (!text.trim()) invalid();
        return text;
      }
      if (frame.status === 'cancelled') throw interrupted();
      if (frame.status === 'failed') {
        throw new MobileError(typeof frame.error === 'string' && frame.error.length <= 200
          ? frame.error : '生成中断，服务商可能已处理本次请求。');
      }
      const delayed = performance.now() - lastProgress >= 30_000;
      if (delayed !== waiting) {
        waiting = delayed;
        onWait?.(waiting ? '已有 30 秒没收到新内容。可以继续等待或手动停止。服务商可能仍在处理，应用不会自动重发。' : '');
      }
      if (frame.text.length < 16383) await nextPoll(signal);
    }
  } finally {
    if (waiting) onWait?.('');
  }
}

export async function generateDirect(
  messages: DirectMessage[],
  signal: AbortSignal,
  onText?: (chunk: string) => void,
  expectedProfile?: Pick<DirectProfile, 'id'>,
  options?: { keepWritingDraft?: true; onWait?: (notice: string) => void },
) {
  if (signal.aborted) throw interrupted();
  const writing = options && Object.hasOwn(options, 'keepWritingDraft') ? options.keepWritingDraft : undefined;
  if (writing !== undefined && (writing !== true || messages.length !== 1 ||
    messages[0].role !== 'user' || !messages[0].content.trim() || messages[0].content.length > 180000)) invalid();
  const profile = await readProfile();
  if (!profile) throw new MobileError('请先在设置中添加模型连接。');
  if (profile.keyUnavailable) throw new MobileError('本机密钥不可用，请到设置重新填写或删除连接。');
  if (expectedProfile && expectedProfile.id !== profile.id) {
    throw new MobileError('模型连接已更换，请检查当前设置后重新确认。');
  }
  // 用户确认和原生执行使用同一份快照。时限只影响本机，不加入服务商请求体。
  const timeoutSeconds = readDirectTimeout();
  const hint = profile.baseUrl.startsWith('http:') ? '\n当前连接为 HTTP 明文，传输内容可能被读取。' : '';
  if (signal.aborted || !window.confirm(
    '将本次输入、选中的资料和提示词直接发送到\n' + profile.baseUrl +
    '\n模型为 ' + profile.model + '，费用由该服务商结算。' + hint +
    (timeoutSeconds ? '\n本机直连总时限为 ' + timeoutSeconds + ' 秒，到时停止等待，服务商仍可能计费。' : '') +
    (writing ? '\n本次随笔的输入和收到的正文将作为草稿保存在本机。' : '') + '\n确认发送？',
  )) throw interrupted();
  if (signal.aborted) throw interrupted();

  // 先等待 dispatch 回执，再处理派发期间的取消，防止先取消了一个尚不存在的请求。
  const requestId = crypto.randomUUID();
  let cancellation: Promise<boolean> | undefined;
  const cancel = () => {
    cancellation ??= cancelDirect(requestId).then(() => true, () => false);
  };
  try {
    const started = await mobile('directStart', {
      requestId, profileId: profile.id, messages, ...(writing ? { keepWritingDraft: true } : {}),
      ...(timeoutSeconds ? { timeoutSeconds } : {}),
    });
    if (started.requestId !== requestId) invalid();
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
    return await followDirect(requestId, signal, onText, options?.onWait);
  } finally {
    signal.removeEventListener('abort', cancel);
    // 回执丢失或无法解析时，原生仍可能已经发出请求。只按本次生成的 UUID 停止，绝不重发。
    if (signal.aborted) cancel();
    if (cancellation && !await cancellation) {
      throw new MobileError('未能确认停止，请在最近一次生成中检查。服务商可能已计费。');
    }
    if (signal.aborted) throw interrupted();
  }
}

export function describeDirectError(error: unknown) {
  if (error instanceof MobileError) return error.message;
  if (error instanceof DOMException && error.name === 'AbortError') return '已停止。本机保留已收到的内容，已发出的请求可能计费。';
  return '未能确认本次请求的结果，请先查看最近一次生成。';
}
