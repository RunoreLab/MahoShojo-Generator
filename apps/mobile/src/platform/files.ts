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
  const result = await mobile(share ? 'shareFile' : 'exportFile', { name, mime, base64: toBase64(bytes) });
  return share ? result.opened === true : result.saved === true;
}

export async function downloadBytes(name: string, bytes: Uint8Array, mime: string) {
  if (!await exportFile(name, bytes, mime)) throw new MobileError('已取消导出。');
}
export function download(name: string, text: string, mime = 'application/json') {
  return downloadBytes(name, new TextEncoder().encode(text), mime);
}
