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
export const RpgTechniqueSchema = z.object({
  name: z.string().trim().min(1).max(16),
  source: z.string().trim().min(1).max(80),
  stage: z.enum(['early', 'middle', 'late']),
  effect: z.enum(['strike', 'guard', 'reflect', 'heal', 'charge', 'pierce', 'burn', 'weaken', 'drain', 'finish']),
  condition: z.enum(['any', 'magic', 'physical', 'guarding', 'afterGuard']),
  lowHp: z.boolean(),
  spend: z.number().int().min(0).max(3),
  exhaust: z.boolean(),
}).strict();

/** Untrusted suggestions only. The engine owns magnitudes, action order, unlocks and rewards. */
export const RpgDraftSchema = z.object({
  style: RpgStyleSchema,
  growth: RpgGrowthSchema,
  trait: z.string().trim().min(1).max(80),
  caution: z.string().trim().max(120),
  skills: z.array(RpgTechniqueSchema).max(4),
}).strict();
export type RpgDraft = z.infer<typeof RpgDraftSchema>;
export type RpgStyle = z.infer<typeof RpgStyleSchema>;
export type RpgGrowth = z.infer<typeof RpgGrowthSchema>;
export type RpgTechnique = z.infer<typeof RpgTechniqueSchema>;
