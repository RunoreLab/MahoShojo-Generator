import {
  RPG_GENERATION_CONFIG,
  RpgEvidenceError,
  validateRpgDraft,
} from '@mahoshojo/ai-core/rpg';
import { StructuredJsonParseError } from '@mahoshojo/ai-core/structured-json';
import type { RpgSource } from '@mahoshojo/contracts/rpg';
import {
  createGenerateRpgBlueprintService,
  type GenerateRpgBlueprintInput,
} from '@mahoshojo/hosted-api/generate-rpg-blueprint';
import {
  completeStep,
  jsonResponse,
  respondStep,
  type StepResult,
} from '@mahoshojo/hosted-api/regular-generation';
import {
  resolveCustomProviderRuntime,
  type CustomProviderRuntimeDependencies,
  type CustomProviderRuntimeOptions,
} from './custom-provider-runtime';

type RpgProvider = {
  options: CustomProviderRuntimeOptions;
  modelOverride?: string;
};

export interface GenerateRpgBlueprintRuntimeDependencies extends CustomProviderRuntimeDependencies {
  checkRateLimit(_input: {
    request: Request;
    actionType: 'rpg_blueprint_generate';
    requestId: string;
    providerMode: 'custom' | 'system';
  }): Promise<Response | null>;
  enforceSafety(_input: {
    request: Request;
    text: string;
    aiPromptTemplate: 'free';
    sensitiveWordReason: string;
  }): Promise<Response | null>;
  generateWithAI(
    _source: RpgSource,
    _config: typeof RPG_GENERATION_CONFIG & { modelOverride?: string },
    _options: CustomProviderRuntimeOptions & { abortSignal: AbortSignal },
  ): Promise<unknown>;
  checkOutputSafety(_text: string): Promise<{ hasSensitiveWords: boolean }>;
  applyShieldWords(_text: string): { filteredText: string };
  logError(_error: unknown): void;
}

const resolveProvider = (
  input: GenerateRpgBlueprintInput,
  ports: CustomProviderRuntimeDependencies,
): StepResult<RpgProvider> => {
  const payload = input.customProvider;
  const limit = RPG_GENERATION_CONFIG.maxOutputTokens;
  const maxOutputTokens = Math.min(
    payload?.generationOverrides?.maxOutputTokens ?? payload?.maxOutputTokens ?? limit,
    limit,
  );
  const bounded = payload && {
    ...payload,
    maxOutputTokens,
    generationOverrides: { ...payload.generationOverrides, maxOutputTokens },
  };
  const resolved = resolveCustomProviderRuntime(bounded, ports, {
    nonSystemLoadBalanceStrategy: 'custom',
    exposeEmptyBaseUrlModelOverride: true,
  });
  if (resolved.response) return respondStep(resolved.response);
  if (!payload) {
    // 默认站方通道也要覆盖部署配置中的 generationOverrides，不能绕过任务预算。
    return completeStep({
      options: {
        ...resolved.options,
        generationSettingsContext: { providerId: 'system', userOverrides: { maxOutputTokens } },
      },
    });
  }
  // 只有已解析到目录端点且带自备密钥的请求能走自备冷却，禁止因缺失端点转向站方。
  if (payload.providerId !== 'system' && !resolved.options.providerOverride) {
    return respondStep(jsonResponse({ error: '自备模型缺少可用的供应商端点' }, 400));
  }
  return completeStep(resolved);
};

export const createGenerateRpgBlueprintRuntime = (
  dependencies: GenerateRpgBlueprintRuntimeDependencies,
) => {
  const ports = Object.freeze({ ...dependencies });
  const service = createGenerateRpgBlueprintService<RpgProvider>({
    resolveProvider: (input) => resolveProvider(input, ports),
    reserve: (request, { requestId }, { options }) => ports.checkRateLimit({
      request,
      requestId,
      actionType: 'rpg_blueprint_generate',
      providerMode: options.providerOverride ? 'custom' : 'system',
    }),
    enforceSafety: (request, { source }) => ports.enforceSafety({
      request,
      text: source.name + '\n' + source.text,
      aiPromptTemplate: 'free',
      sensitiveWordReason: '角色资料含敏感词',
    }),
    generate: async (request, { source }, provider) => {
      try {
        const generated = await ports.generateWithAI(
          source,
          provider.modelOverride
            ? { ...RPG_GENERATION_CONFIG, modelOverride: provider.modelOverride }
            : RPG_GENERATION_CONFIG,
          { ...provider.options, abortSignal: request.signal },
        );
        const draft = validateRpgDraft(generated, source);
        const safety = await ports.checkOutputSafety(JSON.stringify(draft));
        if (safety.hasSensitiveWords) {
          return respondStep(jsonResponse({ error: '成长方案内容不合规', shouldRedirect: true }, 400));
        }
        const mask = (text: string) => ports.applyShieldWords(text).filteredText;
        const filtered = {
          ...draft,
          trait: mask(draft.trait),
          caution: mask(draft.caution),
          skills: draft.skills.map((skill) => ({
            ...skill, name: mask(skill.name), source: mask(skill.source),
          })),
        };
        // 屏蔽替换不能让一条已改变的引文成为“核对过”的证据。
        return completeStep(validateRpgDraft(filtered, source));
      } catch (error) {
        if (error instanceof RpgEvidenceError) {
          return respondStep(jsonResponse({ error: error.message, code: 'RPG_EVIDENCE_MISSING' }, 422));
        }
        if (error instanceof StructuredJsonParseError) {
          return respondStep(jsonResponse({
            error: '模型返回的成长方案格式有误，未能应用。', code: 'RPG_INVALID_OUTPUT',
          }, 502));
        }
        throw error;
      }
    },
    logError: ports.logError,
  });
  return Object.freeze({ service });
};
