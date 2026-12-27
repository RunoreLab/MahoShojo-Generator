import { RpgBlueprintRequestSchema, rpgBlueprintResponse, type RpgDraft } from '@mahoshojo/contracts/rpg';
import { z } from 'zod/v3';
import {
  CustomProviderRequestSchema,
  buildHostedGenerationErrorPayload,
  completeStep,
  createSafeHostedGenerationError,
  jsonResponse,
  respondStep,
  type StepResult,
} from './regular-generation';

const RequestSchema = RpgBlueprintRequestSchema.extend({
  customProvider: CustomProviderRequestSchema.extend({
    providerId: z.string().trim().min(1).max(128),
    modelId: z.string().trim().min(1).max(256),
    apiKey: z.string().max(4_096),
  }).strict().optional(),
});

export type GenerateRpgBlueprintInput = z.infer<typeof RequestSchema>;
export type GenerateRpgBlueprintService = (_request: Request) => Promise<Response>;

export interface GenerateRpgBlueprintDependencies<Provider> {
  resolveProvider(_input: GenerateRpgBlueprintInput): StepResult<Provider>;
  reserve(_request: Request, _input: GenerateRpgBlueprintInput, _provider: Provider): Promise<Response | null>;
  enforceSafety(_request: Request, _input: GenerateRpgBlueprintInput): Promise<Response | null>;
  generate(
    _request: Request,
    _input: GenerateRpgBlueprintInput,
    _provider: Provider,
  ): Promise<StepResult<RpgDraft>>;
  logError(_error: unknown): void;
}

const BODY_LIMIT_BYTES = 64 * 1_024;
const tooLarge = () => respondStep(jsonResponse({ error: '角色资料请求过大' }, 413));
const invalidInput = () => respondStep(jsonResponse({ error: '请求参数无效' }, 400));

/** 同时限制声明大小和实际读取的字节数。未知键、密钥和角色正文都不回显。 */
const readInput = async (request: Request): Promise<StepResult<GenerateRpgBlueprintInput>> => {
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
    return respondStep(jsonResponse({ error: '请使用 JSON 提交角色资料' }, 415));
  }
  if (Number(request.headers.get('content-length')) > BODY_LIMIT_BYTES) return tooLarge();
  const reader = request.body?.getReader();
  if (!reader) return invalidInput();
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let size = 0;
    let text = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > BODY_LIMIT_BYTES) {
        void reader.cancel().catch(() => undefined);
        return tooLarge();
      }
      text += decoder.decode(value, { stream: true });
    }
    const parsed = RequestSchema.safeParse(JSON.parse(text + decoder.decode()));
    return parsed.success ? completeStep(parsed.data) : invalidInput();
  } catch {
    return invalidInput();
  } finally {
    reader.releaseLock();
  }
};

export const createGenerateRpgBlueprintService = <Provider>(
  dependencies: GenerateRpgBlueprintDependencies<Provider>,
): GenerateRpgBlueprintService => {
  const handle = async (request: Request): Promise<Response> => {
    if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405);
    const input = await readInput(request);
    if (!input.completed) return input.response;
    const provider = dependencies.resolveProvider(input.value);
    if (!provider.completed) return provider.response;

    // 配置可能启用付费 AI 安全检查。所有可能产生外部费用的步骤都必须在占位成功后执行。
    request.signal.throwIfAborted();
    const rejection = await dependencies.reserve(request, input.value, provider.value);
    if (rejection) return rejection;
    request.signal.throwIfAborted();
    const safety = await dependencies.enforceSafety(request, input.value);
    request.signal.throwIfAborted();
    if (safety) return safety;
    const draft = await dependencies.generate(request, input.value, provider.value);
    return draft.completed ? jsonResponse(rpgBlueprintResponse(draft.value), 200) : draft.response;
  };

  return async (request) => {
    let response: Response;
    try {
      response = await handle(request);
    } catch (error) {
      dependencies.logError(createSafeHostedGenerationError(error));
      response = request.signal.aborted
        ? jsonResponse({ code: 'AI_REQUEST_ABORTED', error: '角色成长方案生成已取消' }, 499)
        : jsonResponse(buildHostedGenerationErrorPayload(error, '角色成长方案生成失败'), 500);
    }
    response.headers.set('Cache-Control', 'no-store');
    return response;
  };
};
