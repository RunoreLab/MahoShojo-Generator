import { describe, expect, it } from 'vitest';

import { createProviderModel } from '../src/node-runtime/provider-model';
import { parseAIProvidersFromEnv } from '../src/node-runtime/providers';

describe('Node AI provider URL boundary', () => {
  it.each([
    'https://user:secret@provider.example/v1',
    'https://provider.example/v1?token=secret',
    'https://provider.example/v1#secret',
    'http://provider.example/v1',
  ])('rejects credential-bearing or insecure provider URL %s', (baseUrl) => {
    expect(parseAIProvidersFromEnv({
      NODE_ENV: 'production',
      AI_API_KEY: 'server-secret',
      AI_BASE_URL: baseUrl,
    })).toEqual([]);
  });

  it('enforces an optional server-owned origin allowlist', () => {
    expect(parseAIProvidersFromEnv({
      NODE_ENV: 'production',
      AI_API_KEY: 'server-secret',
      AI_BASE_URL: 'https://provider.example/v1',
      AI_PROVIDER_ALLOWED_ORIGINS: 'https://trusted.example',
    })).toEqual([]);
    expect(parseAIProvidersFromEnv({
      NODE_ENV: 'production',
      AI_API_KEY: 'server-secret',
      AI_BASE_URL: 'https://provider.example/v1',
      AI_PROVIDER_ALLOWED_ORIGINS: 'https://provider.example',
    })).toHaveLength(1);
  });

  it('does not let NODE_ENV=development enable loopback HTTP on a production target', () => {
    expect(parseAIProvidersFromEnv({
      NODE_ENV: 'development',
      HOSTED_API_ENVIRONMENT: 'production',
      AI_API_KEY: 'server-secret',
      AI_BASE_URL: 'http://127.0.0.1:11434/v1',
    })).toEqual([]);
  });

  it('allows loopback HTTP only on an explicit local target', () => {
    expect(parseAIProvidersFromEnv({
      NODE_ENV: 'production',
      HOSTED_API_ENVIRONMENT: 'local',
      AI_API_KEY: 'server-secret',
      AI_BASE_URL: 'http://127.0.0.1:11434/v1',
    })).toHaveLength(1);
  });
});

describe('AI SDK 提供商模型选择', () => {
  it.each([
    ['openai', 'openai.chat'],
    ['google', 'google.generative-ai'],
    ['deepseek', 'deepseek.chat'],
  ] as const)('%s 保留协议及自定义模型 ID', (type, expectedProvider) => {
    const model = createProviderModel({
      type,
      apiKey: 'test-key',
      baseUrl: 'https://provider.example/v1',
    }, 'custom-model');

    expect(model.provider).toBe(expectedProvider);
    expect(model.modelId).toBe('custom-model');
  });

  it('沿用环境配置中旧类型的 OpenAI 默认模型入口', () => {
    const [provider] = parseAIProvidersFromEnv({
      AI_PROVIDERS_CONFIG: JSON.stringify([{
        name: 'legacy-gateway',
        type: 'legacy-gateway',
        apiKey: 'test-key',
        baseUrl: 'https://provider.example/v1',
        model: 'custom-model',
      }]),
    });

    expect(createProviderModel(provider, 'custom-model')).toMatchObject({
      provider: 'openai.responses',
      modelId: 'custom-model',
    });
  });
});
