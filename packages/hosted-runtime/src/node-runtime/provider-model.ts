import { createDeepSeek } from '@ai-sdk/deepseek';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';

import type { AIProvider } from './types';

export function createProviderModel(
  provider: Pick<AIProvider, 'type' | 'apiKey' | 'baseUrl'>,
  modelId: string,
  providerFetch?: typeof fetch,
) {
  const settings = { apiKey: provider.apiKey, baseURL: provider.baseUrl, fetch: providerFetch };

  // 各 SDK 按模型 ID 推导不同的泛型。在分支内创建模型，保留 OpenAI 兼容通道的 Chat 协议。
  switch (provider.type) {
    case 'google':
      return createGoogleGenerativeAI(settings)(modelId);
    case 'deepseek':
      return createDeepSeek(settings)(modelId);
    case 'openai':
      return createOpenAI(settings).chat(modelId);
  }
}
