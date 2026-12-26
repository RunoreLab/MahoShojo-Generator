import { RPG_GENERATION_CONFIG, validateRpgDraft } from '@mahoshojo/ai-core/rpg';
import {
  RpgBlueprintRequestSchema, RpgDraftSchema, type RpgBlueprintRequest, type RpgDraft, type RpgSource,
} from '@mahoshojo/contracts/rpg';
import {
  executeDesktopHostedJsonGeneration, executeDirectGeneration, GenerationTransportError,
  type DesktopDirectGenerationFamily, type DesktopGenerationIntent, type DesktopHostedJsonExecutionOptions,
  type DesktopHostedJsonGenerationFamily,
} from '../generation/executor';

type RpgIntent = DesktopGenerationIntent & {
  mode: 'direct-local' | 'direct-remote' | 'hosted-json';
  generationMode: 'non-stream';
};

const directFamily: DesktopDirectGenerationFamily<RpgSource, RpgIntent, 'rpg'> = {
  cardNoun: '成长方案',
  createDirectConfig: () => RPG_GENERATION_CONFIG,
  buildStructuredCard: (data, source) => ({ cardKind: 'rpg', card: validateRpgDraft(data, source) }),
  createError: (rawText, cause) => new GenerationTransportError(rawText, cause, '生成连接中断，请确认是否已产生费用。'),
};

const hostedFamily: DesktopHostedJsonGenerationFamily<RpgBlueprintRequest, RpgIntent, 'rpg'> = {
  cardNoun: '成长方案',
  jsonRouteId: 'generate-rpg-blueprint',
  buildHostedBody: ({ requestId, source }) => ({ requestId, source }),
  normalizeHostedJsonCard: (data, { source }) => {
    const draft = data && typeof data === 'object' && 'draft' in data ? data.draft : null;
    return { cardKind: 'rpg', card: validateRpgDraft(draft, source) };
  },
};

export async function executeRpgGeneration(
  options: DesktopHostedJsonExecutionOptions,
  source: RpgSource,
  intent: RpgIntent,
  signal: AbortSignal,
): Promise<RpgDraft> {
  const input = RpgBlueprintRequestSchema.parse({ requestId: intent.requestId, source });
  if (!options.providerTarget) throw new Error('请选择可用的模型连接。');
  const result = intent.mode === 'hosted-json'
    ? await executeDesktopHostedJsonGeneration(hostedFamily, options, input, intent, signal)
    : await executeDirectGeneration(directFamily, options, input.source, {
        ...intent,
        mode: intent.mode,
        overrides: {
          ...intent.overrides,
          maxOutputTokens: Math.min(
            intent.overrides?.maxOutputTokens ?? RPG_GENERATION_CONFIG.maxOutputTokens,
            RPG_GENERATION_CONFIG.maxOutputTokens,
          ),
        },
      }, signal);

  switch (result.status) {
    case 'completed':
      return RpgDraftSchema.parse(result.card);
    case 'cancelled':
      throw new DOMException('已取消等待成长方案。', 'AbortError');
    case 'invalid-output':
      throw new Error('成长方案格式或技能出处校验失败，未写入本地存档。');
    default:
      throw new Error(result.message);
  }
}
