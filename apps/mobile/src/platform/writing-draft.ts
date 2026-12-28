import { mobile, MobileError } from './bridge';
import { isDirectId } from './direct';

export type WritingDraft = {
  requestId: string;
  units: number;
  complete: boolean;
  active: boolean;
  saveFailed: boolean;
};

function invalid(): never {
  throw new MobileError('随笔草稿无法完整读取，已保留本机副本。请重新检查。');
}

export async function inspectWritingDraft(): Promise<WritingDraft | null> {
  const { draft } = await mobile('writingInspect');
  if (draft === null) return null;
  if (!draft || typeof draft !== 'object') invalid();
  const { requestId, units, complete, active, saveFailed } = draft as Record<string, unknown>;
  if (!isDirectId(requestId) || typeof units !== 'number' || !Number.isInteger(units) || units < 0 ||
      units > 4 * 1024 * 1024 || typeof complete !== 'boolean' || typeof active !== 'boolean' ||
      typeof saveFailed !== 'boolean' || (complete && (!units || saveFailed || active))) invalid();
  return { requestId, units, complete, active, saveFailed };
}

export async function readWritingDraft(draft: WritingDraft) {
  if (draft.active || !isDirectId(draft.requestId)) invalid();
  let prompt = '';
  let text = '';
  // 第一段带入用户输入，即使写入正文前就中断，也能单独找回输入。
  do {
    const offset = text.length;
    const part = await mobile('writingRead', { requestId: draft.requestId, offset });
    if (part.requestId !== draft.requestId || part.offset !== offset || part.units !== draft.units ||
        part.complete !== draft.complete || typeof part.text !== 'string' || part.text.length > 65536 ||
        offset + part.text.length > draft.units || (!part.text && offset < draft.units) ||
        /[\uD800-\uDFFF]/u.test(part.text)) invalid();
    if (offset === 0) {
      if (typeof part.prompt !== 'string' || !part.prompt.trim() || part.prompt.length > 180000 ||
          /[\uD800-\uDFFF]/u.test(part.prompt)) invalid();
      prompt = part.prompt;
    } else if (part.prompt !== undefined) invalid();
    text += part.text;
  } while (text.length < draft.units);
  return { prompt, text };
}

export async function discardWritingDraft(draft: WritingDraft) {
  if (draft.active || !isDirectId(draft.requestId)) invalid();
  const { discarded } = await mobile('writingDiscard', { requestId: draft.requestId });
  if (discarded !== draft.requestId) throw new MobileError('未能确认删除结果，请重新检查草稿。');
}
