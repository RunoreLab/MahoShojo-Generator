import { mobile, MobileError } from './bridge';
import { MAX_FILE_BYTES } from './files';

export type ExportDraft = { id: string; name: string; byteLength: number; unreadable: boolean };

const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);

function invalid(): never {
  throw new MobileError('无法确认本机导出暂存，请重新检查。');
}

export async function inspectExport(): Promise<ExportDraft | null> {
  const { pending } = await mobile('pendingExport');
  if (pending === null) return null;
  if (!pending || typeof pending !== 'object') invalid();
  const { id, name, byteLength, unreadable } = pending as Record<string, unknown>;
  if (!validId(id) || typeof name !== 'string' || !name || name === '.' || name === '..' ||
      name.length > 160 || /[\/\\\p{Cc}]/u.test(name) || typeof unreadable !== 'boolean' ||
      typeof byteLength !== 'number' || !Number.isSafeInteger(byteLength) || byteLength < 0 ||
      byteLength > MAX_FILE_BYTES) invalid();
  // 不向视图提供文件路径、内容或系统 URI。
  return { id, name, byteLength, unreadable };
}

export async function handlePendingExport(draft: ExportDraft, discard: boolean) {
  if (!validId(draft.id) || (draft.unreadable && !discard)) invalid();
  const result = await mobile(discard ? 'discardExport' : 'retryExport', { id: draft.id });
  if (discard && result.discarded === true) return 'discarded';
  if (!discard && typeof result.saved === 'boolean') return result.saved ? 'saved' : 'cancelled';
  invalid();
}
