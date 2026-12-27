import { mobile, MobileError } from './bridge';

export const MAX_FILE_BYTES = 8 * 1024 * 1024;

export function toBase64(bytes: Uint8Array) {
  if (bytes.length > MAX_FILE_BYTES) throw new MobileError('单个文件不能超过 8 MiB。');
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 24576) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 24576))));
  }
  return parts.join('');
}

export async function exportFile(name: string, bytes: Uint8Array, mime: string, share = false) {
  try {
    const result = await mobile(share ? 'shareFile' : 'exportFile', { name, mime, base64: toBase64(bytes) });
    const flag = share ? result.opened : result.saved;
    if (typeof flag !== 'boolean') throw new MobileError('未能确认导出结果，请检查所选位置。');
    return flag;
  } catch (error) {
    // 正常保存和首次主动取消均由原生清理。失败时只刷新元数据，不自动再写一次。
    if (!share && typeof window !== 'undefined') window.dispatchEvent(new Event('mobileexportpending'));
    throw error;
  }
}

export async function downloadBytes(name: string, bytes: Uint8Array, mime: string) {
  if (!await exportFile(name, bytes, mime)) throw new MobileError('已取消导出。');
}
export function download(name: string, text: string, mime = 'application/json') {
  return downloadBytes(name, new TextEncoder().encode(text), mime);
}
