import { isTauri, invoke } from '@tauri-apps/api/core';
import { Capacitor, registerPlugin } from '@capacitor/core';

export type Operation =
  | 'cardGet' | 'cardList' | 'cardInsert' | 'cardPut' | 'cardDelete' | 'cardRestore' | 'cardPurge'
  | 'rpgRead' | 'rpgWrite'
  | 'directProfile' | 'directSave' | 'directDelete' | 'directStart' | 'directPoll' | 'directCurrent' | 'directCancel'
  | 'barTheme' | 'homeReady' | 'takeLink' | 'exportFile' | 'shareFile'
  | 'pendingExport' | 'retryExport' | 'discardExport';
type AndroidRequest = { operation: Operation; payload: object };
const plugin = registerPlugin<{ execute: (args: AndroidRequest) => Promise<unknown> }>('Maho');

export function runtime() {
  if (isTauri()) return 'tauri';
  if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') return 'capacitor';
  return 'browser';
}

export class MobileError extends Error {}

export function unwrap(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && 'ok' in raw) {
    if (raw.ok === true && 'data' in raw && raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data)) {
      return raw.data as Record<string, unknown>;
    }
    if (raw.ok === false && 'error' in raw && typeof raw.error === 'string' && raw.error.length <= 200) {
      throw new MobileError(raw.error);
    }
  }
  throw new MobileError('移动端响应格式不兼容，请检查应用版本。');
}

// 仅本地、同包同版本的窄操作。桥异常可能包含输入或平台路径，禁止原样显示、记录或自动重发。
export async function mobile(operation: Operation, payload: object = {}) {
  const request = { operation, payload };
  const host = runtime();
  if (host === 'browser') throw new MobileError('此操作需要在 Android 应用中使用。');
  let result: unknown;
  try {
    result = host === 'tauri' ? await invoke('mobile_call', request) : await plugin.execute(request);
  } catch {
    throw new MobileError('未能确认设备操作结果，请先检查当前状态。');
  }
  return unwrap(result);
}
