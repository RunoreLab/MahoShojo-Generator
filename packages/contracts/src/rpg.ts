import { z } from 'zod/v3';

/** Only the reviewed excerpt goes to the provider. Never send the save, card metadata or account. */
export const RpgSourceSchema = z.object({
  name: z.string().trim().min(1).max(60),
  text: z.string().trim().min(1).max(6000),
}).strict();
export type RpgSource = z.infer<typeof RpgSourceSchema>;

export const RpgBlueprintRequestSchema = z.object({
  requestId: z.string().uuid(),
  source: RpgSourceSchema,
}).strict();
export type RpgBlueprintRequest = z.infer<typeof RpgBlueprintRequestSchema>;

export const RpgStyleSchema = z.enum(['mirror', 'weave', 'edge', 'ember', 'bloom', 'echo']);
export const RpgGrowthSchema = z.enum(['power', 'vitality', 'balanced']);
const allocation = z.number().int().min(-10).max(10);
export const RpgCurveSchema = z.object({ start: allocation, mid: allocation, end: allocation }).strict();
export const RpgTechniqueSchema = z.object({
  name: z.string().trim().min(1).max(16),
  source: z.string().trim().min(1).max(80),
  stage: z.enum(['early', 'middle', 'late']),
  effect: z.enum(['strike', 'guard', 'reflect', 'heal', 'charge', 'pierce', 'burn', 'weaken', 'drain', 'finish']),
  rider: z.enum(['none', 'ward', 'mend']).optional(),
  condition: z.enum(['any', 'magic', 'physical', 'guarding', 'afterGuard']),
  lowHp: z.boolean(),
  spend: z.number().int().min(0).max(3),
  exhaust: z.boolean(),
}).strict();

/** Untrusted suggestions only. The engine owns magnitudes, action order, unlocks and rewards. */
export const RpgDraftSchema = z.object({
  style: RpgStyleSchema,
  growth: RpgGrowthSchema,
  curve: RpgCurveSchema.optional(),
  trait: z.string().trim().min(1).max(80),
  caution: z.string().trim().max(120),
  skills: z.array(RpgTechniqueSchema).max(4),
}).strict();
export type RpgDraft = z.infer<typeof RpgDraftSchema>;
export type RpgStyle = z.infer<typeof RpgStyleSchema>;
export type RpgGrowth = z.infer<typeof RpgGrowthSchema>;
export type RpgTechnique = z.infer<typeof RpgTechniqueSchema>;

// The actual result determines which rules the client can reuse, including during a staged rollout.
export function rpgDraftVersion(draft: RpgDraft): 1 | 2 {
  return draft.curve || draft.skills.some(skill => skill.rider !== undefined) ? 2 : 1;
}

// Older Web and Desktop builds strictly validate draft. Keep their projection free of new keys.
export function rpgBlueprintResponse(draft: RpgDraft) {
  if (rpgDraftVersion(draft) === 1) return { draft };
  const { style, growth, trait, caution } = draft;
  const skills = draft.skills.map(({ name, source, stage, effect, condition, lowHp, spend, exhaust }) =>
    ({ name, source, stage, effect, condition, lowHp, spend, exhaust }));
  return { draft: { style, growth, trait, caution, skills }, draftV2: draft };
}

/** The storage envelope is shared by IndexedDB and the versioned Desktop bridge. */
export const RPG_STORAGE_MAX_BYTES = 4 * 1024 * 1024;
export const RpgStorageRevisionSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const RpgStorageDocumentSchema = z.string().refine((document) => {
  if (document.length > RPG_STORAGE_MAX_BYTES
    || new TextEncoder().encode(document).byteLength > RPG_STORAGE_MAX_BYTES) return false;
  try {
    const root: unknown = JSON.parse(document);
    return root !== null && typeof root === 'object' && !Array.isArray(root);
  } catch {
    return false;
  }
}, '存档须为不超过 4 MiB 的 JSON 对象');
export const RpgStorageSnapshotSchema = z.object({
  version: z.literal(1),
  revision: RpgStorageRevisionSchema,
  document: RpgStorageDocumentSchema.nullable(),
}).strict().refine(({ revision, document }) => (revision === 0) === (document === null));
