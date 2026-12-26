import { isGenerationApiRoutePin, type GenerationApiRoutePin } from '@mahoshojo/hosted-api/arena-generation/client';
import { ARENA_GENERATION_DISPATCHED_HEADER } from '@mahoshojo/hosted-api/hosted-dr';
import { authStorage } from '@/lib/auth';
import { INFRASTRUCTURE_ERROR_MESSAGES } from '@/lib/client/apiError';
import { honoApiConfig } from '@/config/hono-api';
import {
  isHonoApiPath,
  resolveGenerationApiUrl,
} from '@/lib/hono-api-routing';
import {
  isHostedDrOperationEligible,
  lookupHostedDrClientOperation,
  selectHostedDrPlacement,
  type HostedDrDecisionReason,
  type HostedPlacementDecision,
} from '@/lib/hosted-dr/client-preflight';
import { hostedDrClientRouting } from '@/config/hosted-routing';
import {
  createHostedDrSelectionTelemetry,
  createHostedDrTerminalTelemetry,
  emitHostedDrClientTelemetry,
  observeHostedDrClientTelemetry,
  type HostedDrClientTelemetryObserver,
} from '@/lib/hosted-dr/client-preflight-telemetry';

export { isHonoApiEnabled, isHonoApiPath, resolveGenerationApiUrl } from '@/lib/hono-api-routing';

export type GenerationApiClientErrorCode =
  | Extract<
    HostedDrDecisionReason,
    'OPERATION_NOT_DECLARED' | 'DR_NOT_ELIGIBLE' | 'NO_READY_PLACEMENT'
  >
  | 'AMBIGUOUS_OPERATION_OUTCOME'
  | 'GENERATION_INTENT_ALREADY_DISPATCHED';

export { isGenerationApiRoutePin };
export type { GenerationApiRoutePin };

export class GenerationApiClientError extends Error {
  readonly code: GenerationApiClientErrorCode;
  readonly decision: HostedPlacementDecision | null;

  constructor(
    code: GenerationApiClientErrorCode,
    message: string,
    decision: HostedPlacementDecision | null = null,
  ) {
    super(message);
    this.name = 'GenerationApiClientError';
    this.code = code;
    this.decision = decision;
  }
}

export const isGenerationApiClientErrorCode = (
  error: unknown,
  code: GenerationApiClientErrorCode,
): boolean => {
  if (!error || typeof error !== 'object' || Array.isArray(error)) return false;
  const candidate = error as { name?: unknown; code?: unknown };
  return candidate.name === 'GenerationApiClientError' && candidate.code === code;
};

type GenerationFetch = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

export type GenerationApiAuth = Readonly<{
  getAuthHeader: () => Promise<string | null>;
  getActivityHeaders: (_options?: { skipSessionBootstrap?: boolean }) => Promise<Record<string, string>>;
}>;

export type GenerationApiIntentDependencies = {
  auth?: GenerationApiAuth;
  fetcher?: GenerationFetch;
  observe?: HostedDrClientTelemetryObserver;
  selectPlacement?: typeof selectHostedDrPlacement;
  /** 同步的最终派发围栏；抛错表示业务请求尚未发出。 */
  beforeDispatch?: () => void;
  onSettled?: () => void;
};

export type GenerationApiIntent = Readonly<{
  dispatch: (input: string, init?: RequestInit) => Promise<Response>;
  getRoutePin: () => GenerationApiRoutePin | null;
  subscribeRoutePinSelected: (
    observer: (_routePin: GenerationApiRoutePin) => void,
  ) => () => void;
}>;

export type PinnedGenerationApiSafeReadDispatcher = Readonly<{
  dispatch: (input: string, init?: RequestInit) => Promise<Response>;
}>;

const unavailableError = (
  decision: HostedPlacementDecision,
): GenerationApiClientError => {
  if (decision.reason === 'DR_NOT_ELIGIBLE') {
    return new GenerationApiClientError(
      decision.reason,
      INFRASTRUCTURE_ERROR_MESSAGES.DR_NOT_ELIGIBLE,
      decision,
    );
  }
  if (decision.reason === 'OPERATION_NOT_DECLARED') {
    return new GenerationApiClientError(
      decision.reason,
      INFRASTRUCTURE_ERROR_MESSAGES.OPERATION_NOT_DECLARED,
      decision,
    );
  }
  return new GenerationApiClientError(
    'NO_READY_PLACEMENT',
    INFRASTRUCTURE_ERROR_MESSAGES.NO_READY_PLACEMENT,
    decision,
  );
};

// 只使用 HostedGenerationErrorPayload 的公开分类。诊断不能证明请求未派发，
// 也不能直接把服务端 message、上游响应或请求 ID 展示给用户。
const readGenerationFailureHint = async (response: Response): Promise<string | undefined> => {
  if (!response.body || response.body.locked) return;
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  let expired = false;
  const deadline = setTimeout(() => {
    expired = true;
    cancel();
  }, 1000);
  try {
    if (response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return;
    const bytes = new Uint8Array(16 * 1024);
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > bytes.length) return;
      bytes.set(value, size);
      size += value.length;
    }
    if (expired) return;
    const payload: unknown = JSON.parse(new TextDecoder().decode(bytes.subarray(0, size)));
    if (!payload || typeof payload !== 'object' || !('code' in payload)) return;
    switch (payload.code) {
      case 'AI_UPSTREAM_TIMEOUT':
        return '等待 AI 响应超时。上游可能仍在处理，请勿立即重复提交。';
      case 'AI_UPSTREAM_REQUEST_FAILED':
        if ('upstreamStatus' in payload && payload.upstreamStatus === 429) {
          return 'AI 渠道当前限流，请稍后再试。';
        }
        return 'AI 渠道请求失败，暂时无法确认生成结果，请勿立即重复提交。';
      case 'AI_PROVIDER_REDIRECT_BLOCKED':
        return 'AI 渠道的重定向被安全策略拦截，请检查渠道配置，勿立即重复提交。';
    }
  } catch {
    // 非 JSON、读取中断等情况保留通用提示。
    return;
  } finally {
    clearTimeout(deadline);
    cancel();
    reader.releaseLock();
  }
};

const ambiguousOutcomeError = (
  decision: HostedPlacementDecision | null,
  message: string = INFRASTRUCTURE_ERROR_MESSAGES.AMBIGUOUS_OPERATION_OUTCOME,
): GenerationApiClientError => new GenerationApiClientError(
  'AMBIGUOUS_OPERATION_OUTCOME',
  message,
  decision,
);

const responseTerminalClass = (
  response: Response,
  ambiguousServerOutcome = true,
): 'response-ok' | 'response-error' | 'ambiguous' => {
  if (response.status >= 500) {
    return ambiguousServerOutcome ? 'ambiguous' : 'response-error';
  }
  return response.ok ? 'response-ok' : 'response-error';
};

const isPotentiallyMutatingMethod = (method: string): boolean => (
  method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS'
);

export const buildGenerationApiHeaders = async (
  auth: GenerationApiAuth,
  headersInit: HeadersInit | undefined,
): Promise<Headers> => {
  const headers = new Headers(headersInit ?? {});
  const authHeader = await auth.getAuthHeader();
  if (authHeader && !headers.has('Authorization')) {
    headers.set('Authorization', authHeader);
  }

  // 会话探测已经由 getAuthHeader 完成；保留串行读取以使用它更新后的身份。
  const activityHeaders = await auth.getActivityHeaders({ skipSessionBootstrap: true });
  for (const [name, value] of Object.entries(activityHeaders)) {
    if (!headers.has(name)) headers.set(name, value);
  }
  return headers;
};

const wrapAmbiguousBodyErrors = (
  response: Response,
  decision: HostedPlacementDecision | null,
  observe: HostedDrClientTelemetryObserver,
  settle: () => void,
  ambiguousServerOutcome: boolean,
): Response => {
  if (!response.body) {
    if (decision) {
      emitHostedDrClientTelemetry(
        observe,
        createHostedDrTerminalTelemetry(
          decision,
          responseTerminalClass(response, ambiguousServerOutcome),
        ),
      );
    }
    settle();
    return response;
  }
  const reader = response.body.getReader();
  const isSse = response.headers.get('content-type')
    ?.toLowerCase()
    .includes('text/event-stream') === true;
  const sseDecoder = isSse ? new TextDecoder() : null;
  let sseTerminalBuffer = '';
  let terminalObserved = false;
  const observeTerminal = (
    terminalClass: Parameters<typeof createHostedDrTerminalTelemetry>[1],
  ) => {
    if (terminalObserved) return;
    terminalObserved = true;
    if (decision) {
      emitHostedDrClientTelemetry(
        observe,
        createHostedDrTerminalTelemetry(decision, terminalClass),
      );
    }
    settle();
  };
  const inspectSseTerminal = (
    chunk?: Uint8Array,
    flush = false,
  ): 'response-ok' | 'response-error' | null => {
    if (!sseDecoder) return null;
    sseTerminalBuffer += chunk
      ? sseDecoder.decode(chunk, { stream: true })
      : sseDecoder.decode();
    sseTerminalBuffer = sseTerminalBuffer.replace(/\r\n?/gu, '\n');
    let separatorIndex = sseTerminalBuffer.indexOf('\n\n');
    while (separatorIndex !== -1) {
      const block = sseTerminalBuffer.slice(0, separatorIndex);
      sseTerminalBuffer = sseTerminalBuffer.slice(separatorIndex + 2);
      const event = block
        .split('\n')
        .find((line) => line.startsWith('event:'))
        ?.slice('event:'.length)
        .trim();
      if (event === 'done') return 'response-ok';
      if (event === 'error') return 'response-error';
      separatorIndex = sseTerminalBuffer.indexOf('\n\n');
    }
    if (flush && sseTerminalBuffer.trim()) {
      const event = sseTerminalBuffer
        .split('\n')
        .find((line) => line.startsWith('event:'))
        ?.slice('event:'.length)
        .trim();
      sseTerminalBuffer = '';
      if (event === 'done') return 'response-ok';
      if (event === 'error') return 'response-error';
    }
    if (sseTerminalBuffer.length > 65_536) {
      sseTerminalBuffer = sseTerminalBuffer.slice(-1024);
    }
    return null;
  };
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const chunk = await reader.read();
        if (chunk.done) {
          const sseTerminal = inspectSseTerminal(undefined, true);
          if (sseTerminal) observeTerminal(sseTerminal);
          if (isSse && !terminalObserved) {
            observeTerminal('ambiguous');
            controller.error(ambiguousOutcomeError(decision));
            return;
          }
          if (!isSse) {
            observeTerminal(responseTerminalClass(response, ambiguousServerOutcome));
          }
          controller.close();
        } else {
          const sseTerminal = inspectSseTerminal(chunk.value);
          if (sseTerminal) observeTerminal(sseTerminal);
          controller.enqueue(chunk.value);
        }
      } catch {
        observeTerminal('ambiguous');
        controller.error(ambiguousOutcomeError(decision));
      }
    },
    async cancel(reason) {
      const hadExplicitTerminal = terminalObserved;
      if (!hadExplicitTerminal) observeTerminal('ambiguous');
      try {
        await reader.cancel(reason);
      } catch {
        // dispatch 后的取消结果始终按 ambiguous 投影，不泄漏底层 stream 错误。
      }
      if (!hadExplicitTerminal) throw ambiguousOutcomeError(decision);
    },
  });
  return new Response(body, {
    headers: response.headers,
    status: response.status,
    statusText: response.statusText,
  });
};

type PinnedGenerationApiSafeReadDependencies = Pick<
  GenerationApiIntentDependencies,
  'auth' | 'fetcher' | 'observe' | 'beforeDispatch'
>;

export const createPinnedGenerationApiSafeReadDispatcher = (
  routePin: GenerationApiRoutePin,
  {
    auth = authStorage,
    fetcher = fetch,
    observe = observeHostedDrClientTelemetry,
    beforeDispatch,
  }: PinnedGenerationApiSafeReadDependencies = {},
): PinnedGenerationApiSafeReadDispatcher => {
  if (!isGenerationApiRoutePin(routePin)) {
    throw new TypeError('GENERATION_API_ROUTE_PIN_INVALID');
  }
  const pinnedRoute = Object.freeze({ placement: routePin.placement });

  return Object.freeze({
    async dispatch(input: string, init: RequestInit = {}): Promise<Response> {
      const method = (init.method ?? 'GET').trim().toUpperCase();
      const operation = lookupHostedDrClientOperation(input, method);
      const isVerifiedSafeRead = (method === 'GET' || method === 'HEAD')
        && operation !== null
        && operation.safety === 'safe-read'
        && isHostedDrOperationEligible(operation);
      if (!isVerifiedSafeRead) {
        throw new Error('PINNED_GENERATION_SAFE_READ_NOT_ALLOWED');
      }

      const headers = await buildGenerationApiHeaders(auth, init.headers);
      const target = pinnedRoute.placement === 'hono-primary'
        ? `${hostedDrClientRouting.primaryOrigin.replace(/\/+$/u, '')}${input}`
        : input;
      beforeDispatch?.();
      let response: Response;
      try {
        response = await fetcher(target, {
          ...init,
          method,
          headers,
          credentials: pinnedRoute.placement === 'hono-primary'
            ? 'omit'
            : (init.credentials ?? 'same-origin'),
        });
      } catch {
        throw ambiguousOutcomeError(null);
      }
      return wrapAmbiguousBodyErrors(response, null, observe, () => undefined, false);
    },
  });
};

export const createGenerationApiIntent = ({
  auth = authStorage,
  fetcher = fetch,
  observe = observeHostedDrClientTelemetry,
  selectPlacement = selectHostedDrPlacement,
  beforeDispatch,
  onSettled,
}: GenerationApiIntentDependencies = {}): GenerationApiIntent => {
  let consumed = false;
  let settled = false;
  let routePin: GenerationApiRoutePin | null = null;
  let routePinReadyForDispatch = false;
  const routePinObservers = new Set<(routePin: GenerationApiRoutePin) => void>();
  const notifyRoutePinSelected = () => {
    if (!routePin) return;
    routePinReadyForDispatch = true;
    for (const observer of routePinObservers) {
      try {
        observer(routePin);
      } catch {
        // route pin observer 不得改变业务请求 dispatch 结果。
      }
    }
    routePinObservers.clear();
  };
  const settle = () => {
    if (settled) return;
    settled = true;
    try {
      onSettled?.();
    } catch {
      // lifecycle observer 不得改变客户端权威结果。
    }
  };

  return Object.freeze({
    getRoutePin: () => routePin,
    subscribeRoutePinSelected(observer) {
      if (routePinReadyForDispatch && routePin) {
        try {
          observer(routePin);
        } catch {
          // route pin observer 不得改变业务请求 dispatch 结果。
        }
        return () => undefined;
      }
      routePinObservers.add(observer);
      return () => routePinObservers.delete(observer);
    },
    async dispatch(
      input: string,
      init: RequestInit = {},
    ): Promise<Response> {
      if (consumed) {
        throw new GenerationApiClientError(
          'GENERATION_INTENT_ALREADY_DISPATCHED',
          INFRASTRUCTURE_ERROR_MESSAGES.GENERATION_INTENT_ALREADY_DISPATCHED,
        );
      }
      consumed = true;
      const operationMethod = (init.method ?? 'GET').trim().toUpperCase();
      const ambiguousServerOutcome = isPotentiallyMutatingMethod(operationMethod);

      let target = resolveGenerationApiUrl(input);
      let decision: HostedPlacementDecision | null = null;
      if (honoApiConfig.routingMode === 'client-preflight' && isHonoApiPath(input)) {
        try {
          decision = await selectPlacement({
            path: input,
            method: operationMethod,
            fetcher,
          });
        } catch (error) {
          settle();
          throw error;
        }
        emitHostedDrClientTelemetry(observe, createHostedDrSelectionTelemetry(decision));
        if (decision.placement === 'unavailable') {
          emitHostedDrClientTelemetry(
            observe,
            createHostedDrTerminalTelemetry(decision, 'not-dispatched'),
          );
          settle();
          throw unavailableError(decision);
        }
        routePin = Object.freeze({ placement: decision.placement });
        target = decision.placement === 'hono-primary'
          ? `${honoApiConfig.origin.replace(/\/+$/u, '')}${input}`
          : input;
      }

      let headers: Headers;
      try {
        headers = await buildGenerationApiHeaders(auth, init.headers);
        notifyRoutePinSelected();
        beforeDispatch?.();
      } catch (error) {
        if (decision) {
          emitHostedDrClientTelemetry(
            observe,
            createHostedDrTerminalTelemetry(decision, 'not-dispatched'),
          );
        }
        settle();
        throw error;
      }
      let response: Response;
      try {
        response = await fetcher(target, {
          ...init,
          headers,
          credentials: target === input ? (init.credentials ?? 'same-origin') : 'omit',
        });
      } catch {
        if (decision) {
          emitHostedDrClientTelemetry(
            observe,
            createHostedDrTerminalTelemetry(decision, 'ambiguous'),
          );
        }
        settle();
        throw ambiguousOutcomeError(decision);
      }

      const explicitNotDispatched = response.headers
        .get(ARENA_GENERATION_DISPATCHED_HEADER)
        ?.trim()
        .toLowerCase() === 'false';
      if (ambiguousServerOutcome && response.status >= 500 && !explicitNotDispatched) {
        if (decision) {
          emitHostedDrClientTelemetry(
            observe,
            createHostedDrTerminalTelemetry(decision, 'ambiguous'),
          );
        }
        const hint = await readGenerationFailureHint(response);
        settle();
        throw ambiguousOutcomeError(decision, hint);
      }

      return wrapAmbiguousBodyErrors(
        response,
        decision,
        observe,
        settle,
        ambiguousServerOutcome && !explicitNotDispatched,
      );
    },
  });
};

export type GenerationApiIntentLatch = Readonly<{
  tryAcquire: (_request?: Pick<GenerationApiIntentDependencies, 'auth' | 'beforeDispatch'>) => GenerationApiIntent | null;
}>;

export const createGenerationApiIntentLatch = (
  dependencies: GenerationApiIntentDependencies = {},
): GenerationApiIntentLatch => {
  let activeIntent: GenerationApiIntent | null = null;
  return Object.freeze({
    tryAcquire(request = {}) {
      if (activeIntent) return null;
      const intent = createGenerationApiIntent({
        ...dependencies,
        ...request,
        onSettled: () => {
          if (activeIntent === intent) activeIntent = null;
          dependencies.onSettled?.();
        },
      });
      activeIntent = intent;
      return intent;
    },
  });
};
