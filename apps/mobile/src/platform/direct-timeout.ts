import { MobileError } from './bridge';

// 设备偏好只保留整数秒。编辑时限无需重填密钥，也不会修改连接或正在运行的请求。
const KEY = 'mahoshojo.mobile.directTimeoutSeconds.v1';

function seconds(raw: string) {
  if (!/^[1-9]\d{0,4}$/.test(raw) || Number(raw) > 86400) {
    throw new MobileError('请输入 1 到 86400 之间的整数秒，或留空取消时限。');
  }
  return Number(raw);
}

export function readDirectTimeout(): number | undefined {
  if (typeof window === 'undefined') return undefined;
  try {
    const stored = window.localStorage?.getItem(KEY);
    return stored == null ? undefined : seconds(stored);
  } catch {
    throw new MobileError('无法读取本机直连时限，请在设置中重新保存时限。');
  }
}

export function saveDirectTimeout(input: string) {
  const raw = input.trim();
  const value = raw ? seconds(raw) : undefined;
  try {
    if (value === undefined) window.localStorage.removeItem(KEY);
    else window.localStorage.setItem(KEY, String(value));
  } catch {
    throw new MobileError('未能保存直连时限，请检查本机存储。');
  }
  return value;
}
