import { z } from 'zod/v3';
import { RpgStorageDocumentSchema, RpgStorageRevisionSchema, RpgStorageSnapshotSchema } from './rpg';

// The IPC version is independent of the game document and the SQLite schema.
export const DesktopRpgReadRequestSchema = z.object({ version: z.literal(1) }).strict();
export const DesktopRpgReadResponseSchema = RpgStorageSnapshotSchema;
export const DesktopRpgWriteRequestSchema = DesktopRpgReadRequestSchema.extend({
  expectedRevision: RpgStorageRevisionSchema.max(Number.MAX_SAFE_INTEGER - 1),
  document: RpgStorageDocumentSchema,
});
export const DesktopRpgWriteResponseSchema = DesktopRpgReadRequestSchema.extend({
  revision: RpgStorageRevisionSchema.positive(),
});
export const DesktopRpgErrorSchema = z.enum(['rpg-invalid', 'rpg-conflict', 'rpg-maintenance', 'rpg-unavailable']);
