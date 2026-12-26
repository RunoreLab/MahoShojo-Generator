import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import {
  RpgDraftSchema, RpgSourceSchema, type RpgGrowth, type RpgSource, type RpgStyle,
} from '@mahoshojo/contracts/rpg';
import { inferCharacterKind, isGeneralScenarioCard, isScenarioCard } from '../data-cards';
import { STYLES } from './catalog';
import { BlueprintSchema, type Blueprint } from './state';

function excerpt(value: string, limit: number) {
  return value.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '').trim();
}
function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** Project known card fields only. Never stringify a whole card or arbitrary nested properties. */
export function reviewCard(input: unknown): { source: RpgSource; truncated: boolean } {
  const card = object(input);
  const kind = inferCharacterKind(card);
  if (kind === 'unknown' || isGeneralScenarioCard({ ...card }) || isScenarioCard(card)) {
    throw new Error('请选择魔法少女、残兽或通用角色卡。');
  }
  const rawName = kind === 'magical-girl' ? card.codename : card.name;
  const name = typeof rawName === 'string' ? rawName.trim() : '';
  if (!name) throw new Error('角色卡缺少名称。');
  const lines: string[] = [];
  let truncated = name.length > 60;
  function add(label: string, value: unknown) {
    if (Array.isArray(value) && value.length > 40) truncated = true;
    const values = (Array.isArray(value) ? value.slice(0, 40) : [value])
      .filter((v): v is string => typeof v === 'string' && !!v.trim())
      .map((v) => v.trim().slice(0, 6001));
    if (values.length) lines.push(label + values.join('；'));
  }
  if (kind === 'magical-girl') {
    const gear = object(card.magicConstruct);
    const domain = object(card.wonderlandRule);
    const bloom = object(card.blooming);
    const analysis = object(card.analysis);
    add('魔装·', gear.name);
    add('形态 · ', gear.form);
    add('能力 · ', gear.basicAbilities);
    add('描述 · ', gear.description);
    add('奇境·', domain.name);
    add('规则 · ', domain.description);
    add('发动 · ', domain.activation);
    add('繁开·', bloom.name);
    add('演化 · ', bloom.evolvedAbilities);
    add('进阶形态 · ', bloom.evolvedForm);
    add('强度与代价 · ', bloom.powerLevel);
    add('性格 · ', analysis.coreTraits);
    add('能力分析 · ', analysis.abilityReasoning);
  } else if (kind === 'canshou') {
    add('核心 · ', card.coreConcept);
    add('阶段 · ', card.evolutionStage);
    add('攻击 · ', card.attackMethod);
    add('特殊能力 · ', card.specialAbility);
    add('附肢 · ', card.featuresAndAppendages);
    add('体表 · ', card.materialAndSkin);
    add('观察 · ', card.researcherNotes);
  } else add('', card.content);
  if (!lines.length) add('', card.description);
  const text = lines.join('\n');
  // Empty body remains editable. The AI boundary always requires a non-empty body.
  return { source: { name: excerpt(name, 60), text: excerpt(text, 6000) }, truncated: truncated || text.length > 6000 };
}

export function sourceId(input: RpgSource, manual?: { style: RpgStyle; growth: RpgGrowth }): string {
  const { name, text } = RpgSourceSchema.parse(input);
  const key = JSON.stringify([1, name, text, manual?.style, manual?.growth]);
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
    ...draft, id: sourceId(source), name: source.name, origin: 'ai', caution, skills,
  });
}
