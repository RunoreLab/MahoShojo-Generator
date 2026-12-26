import fixture from '../fixtures/provider-targets.json';
import { describe, expect, it } from 'vitest';
import { DesktopChatGptStatusSchema, DesktopProviderTargetSchema, ProviderTargetSchema, ProviderModelIdSchema, presetApiKeyRef, providerTargetKey } from '../src/provider-target';

describe('provider target identity', () => {
  it('accepts older subscription catalogs and only bounded known reasoning levels', () => {
    const catalog = (reasoningLevels?: unknown) => DesktopChatGptStatusSchema.safeParse({
      connected: true, supported: true, consentRequired: false, connectionId: 'a'.repeat(32),
      accountLabel: null, revocationUnconfirmed: false,
      models: [{ id: 'model', label: 'Model', ...(reasoningLevels === undefined ? {} : { reasoningLevels }) }],
    }).success;
    expect(catalog()).toBe(true);
    expect(catalog(['none', 'medium', 'max'])).toBe(true);
    expect(catalog(['custom'])).toBe(false);
    expect(catalog(Array(8).fill('high'))).toBe(false);
  });
  it('keeps preset and custom identities independent', () => {
    expect(providerTargetKey(ProviderTargetSchema.parse({ kind: 'preset', providerId: 'deepseek' }))).toBe('preset:deepseek');
    expect(providerTargetKey(ProviderTargetSchema.parse({ kind: 'custom', profileId: 'deepseek' }))).toBe('custom:deepseek');
    expect(presetApiKeyRef('deepseek')).toBe('preset:deepseek:api-key');
  });
  it('rejects renderer endpoint and secret injection', () => {
    expect(ProviderTargetSchema.safeParse({ kind: 'preset', providerId: 'deepseek', baseUrl: 'https://evil.test' }).success).toBe(false);
    expect(ProviderTargetSchema.safeParse({ kind: 'preset', providerId: '../other' }).success).toBe(false);
    expect(ProviderTargetSchema.safeParse({ kind: 'system', apiKey: 'secret' }).success).toBe(false);
  });
  it('normalizes new model choices without truncation', () => {
    expect(ProviderModelIdSchema.parse(' model ')).toBe('model');
    expect(ProviderModelIdSchema.safeParse('a'.repeat(200)).success).toBe(true);
    for (const invalid of ['a'.repeat(201), '😀'.repeat(101), 'a\nb', '   ']) {
      expect(ProviderModelIdSchema.safeParse(invalid).success).toBe(false);
    }
  });
});

 it('matches the same identity and normalization fixtures as Rust', () => {
  for (const target of fixture.validTargets) expect(ProviderTargetSchema.parse(target)).toEqual(target);
  for (const target of fixture.invalidTargets) expect(ProviderTargetSchema.safeParse(target).success).toBe(false);
  for (const { target, valid } of fixture.desktopPlanTargets) {
    expect(ProviderTargetSchema.safeParse(target).success).toBe(false);
    expect(DesktopProviderTargetSchema.safeParse(target).success).toBe(valid);
  }
  for (const model of fixture.models) {
    const parsed = ProviderModelIdSchema.safeParse(model.input);
    expect(parsed.success ? parsed.data : null).toBe(model.output);
  }
});
