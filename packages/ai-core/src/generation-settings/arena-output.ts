import { getModelGenerationCapabilities } from './model-capabilities';

const ARENA_NON_THINKING_OUTPUT_TOKENS = 32_768;

/** 仅供竞技场在没有显式上限时使用。DeepSeek 非思考默认 8K，思考默认更高。
 * https://api-docs.deepseek.com/zh-cn/api/create-chat-completion/
 */
export const resolveArenaDefaultMaxOutputTokens = (
  providerId: string,
  modelId: string,
  thinkingMode: 'default' | 'enabled' | 'disabled' = 'default',
): number | undefined => {
  if (providerId !== 'deepseek' || thinkingMode === 'enabled') return undefined;
  // 旧版 chat 别名固定走非思考模式。其他模型必须确认能实际关闭思考。
  if (modelId === 'deepseek-chat') return ARENA_NON_THINKING_OUTPUT_TOKENS;
  const { thinking, maxOutputTokens } = getModelGenerationCapabilities(providerId, modelId);
  if (thinkingMode !== 'disabled' || thinking.adapter !== 'deepseek-thinking-toggle'
    || thinking.canDisable === false || (maxOutputTokens.max ?? 0) < ARENA_NON_THINKING_OUTPUT_TOKENS) return undefined;
  return ARENA_NON_THINKING_OUTPUT_TOKENS;
};
