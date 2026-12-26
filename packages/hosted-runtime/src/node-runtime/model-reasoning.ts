import { extractReasoningMiddleware, wrapLanguageModel } from 'ai';

type HostedModel = Parameters<typeof wrapLanguageModel>[0]['model'];

// MiniMax M3 可能把推理放在 content 内。仅在对应模型的 SDK 边界拆分，
// 避免正文、元数据和结构化 JSON 解析器各自猜测标签语义。
export function withModelReasoning(model: HostedModel): HostedModel {
  if (model.modelId !== 'minimax-m3') return model;
  return wrapLanguageModel({ model, middleware: extractReasoningMiddleware({ tagName: 'think' }) });
}
