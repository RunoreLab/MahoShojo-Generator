import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import {
  RpgDraftSchema, rpgDraftVersion, RpgSourceSchema, type RpgGrowth, type RpgSource, type RpgStyle,
} from '@mahoshojo/contracts/rpg';
import { inferCharacterKind, isGeneralScenarioCard, isScenarioCard } from '../data-cards';
import { collectCustomFields } from './custom-fields';
import { STYLES } from './catalog';
import { BlueprintSchema, type Blueprint } from './state';

function excerpt(value: string, limit: number) {
  return value.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '').trim();
}
function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** Only known fields enter the excerpt automatically. Other material stays local for review. */
export function reviewCard(input: unknown): { source: RpgSource; truncated: boolean; customFields: string[]; recommendedCount: number } {
  const card = object(input);
  const kind = inferCharacterKind(card);
  if (kind === 'unknown' || isGeneralScenarioCard({ ...card }) || isScenarioCard(card)) {
    throw new Error('请选择魔法少女、残兽或通用角色卡。');
  }
  const names = kind === 'magical-girl' ? [card.codename, card.name] : [card.name, card.codename];
  const name = names.find((v): v is string => typeof v === 'string' && !!v.trim())?.trim();
  if (!name) throw new Error('角色卡缺少名称。');
  const lines: string[] = [];
  const projected = new Set<string>();
  let truncated = name.length > 60;
  function add(label: string, path: string) {
    const value = path.split('.').reduce<unknown>((parent, key) => object(parent)[key], card);
    if (Array.isArray(value) && value.length > 40) truncated = true;
    const values = (Array.isArray(value) ? value.slice(0, 40) : [value])
      .filter((v): v is string => typeof v === 'string' && !!v.trim())
      .map((v) => v.trim().slice(0, 6001));
    if (values.length) {
      lines.push(label + values.join('；'));
      if (!Array.isArray(value) || value.length <= 40) projected.add(path);
    }
  }
  if (kind === 'magical-girl') {
    add('魔装·', 'magicConstruct.name');
    add('形态 · ', 'magicConstruct.form');
    add('能力 · ', 'magicConstruct.basicAbilities');
    add('描述 · ', 'magicConstruct.description');
    add('奇境·', 'wonderlandRule.name');
    add('规则 · ', 'wonderlandRule.description');
    add('发动 · ', 'wonderlandRule.activation');
    add('繁开·', 'blooming.name');
    add('演化 · ', 'blooming.evolvedAbilities');
    add('进阶形态 · ', 'blooming.evolvedForm');
    add('强度与代价 · ', 'blooming.powerLevel');
    add('性格 · ', 'analysis.coreTraits');
    add('能力分析 · ', 'analysis.abilityReasoning');
  } else if (kind === 'canshou') {
    add('核心 · ', 'coreConcept');
    add('阶段 · ', 'evolutionStage');
    add('攻击 · ', 'attackMethod');
    add('特殊能力 · ', 'specialAbility');
    add('附肢 · ', 'featuresAndAppendages');
    add('体表 · ', 'materialAndSkin');
    add('观察 · ', 'researcherNotes');
  } else add('', 'content');
  if (!lines.length) add('', 'description');
  const text = lines.join('\n');
  const extra = collectCustomFields(card, text.length > 6000 ? new Set() : projected);
  // Empty body remains editable. The AI boundary always requires a non-empty body.
  return {
    source: { name: excerpt(name, 60), text: excerpt(text, 6000) },
    truncated: truncated || text.length > 6000 || extra.truncated,
    customFields: extra.customFields, recommendedCount: extra.recommendedCount,
  };
}

type SourceRules = { style: RpgStyle; growth: RpgGrowth } | { version: 1 | 2 };

export function sourceId(input: RpgSource, rules: SourceRules = { version: 2 }): string {
  const { name, text } = RpgSourceSchema.parse(input);
  const manual = 'style' in rules ? rules : undefined;
  const version = 'version' in rules ? rules.version : 1;
  const key = JSON.stringify([version, name, text, manual?.style, manual?.growth]);
  return (manual ? 'manual-' : 'ai-') + bytesToHex(sha256(new TextEncoder().encode(key)));
}

export function manualCard(input: RpgSource, style: RpgStyle, growth: RpgGrowth): Blueprint {
  const source = RpgSourceSchema.parse(input);
  return BlueprintSchema.parse({
    id: sourceId(source, { style, growth }), name: source.name, style, growth,
    origin: 'manual', trait: STYLES[style].hint, caution: '采用本地训练招式，没有提炼原卡技能。', skills: [],
  });
}

export function generatedCard(input: RpgSource, value: unknown): Blueprint {
  const source = RpgSourceSchema.parse(input);
  const draft = RpgDraftSchema.parse(value);
  const seen = new Set<string>();
  const skills = draft.skills.filter((skill) => {
    if (!source.text.includes(skill.source) || seen.has(skill.name)
      || (skill.effect === 'reflect' && skill.condition === 'guarding')) return false;
    seen.add(skill.name);
    return true;
  });
  if (!skills.length && draft.skills.length) throw new Error('技能出处或触发条件无效，请核对资料或选用本地模板。');
  const caution = skills.length === draft.skills.length ? draft.caution
    : excerpt(draft.caution, 93) + '部分招式重复、条件冲突或缺少依据，已略去。';
  return BlueprintSchema.parse({
    ...draft, id: sourceId(source, { version: rpgDraftVersion({ ...draft, skills }) }),
    name: source.name, origin: 'ai', caution, skills,
  });
}
