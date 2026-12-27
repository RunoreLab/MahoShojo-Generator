import { useCallback, useRef } from 'react';
import { MAX_FILE_BYTES } from '../../platform/files';
import { useLeaveGuard } from '../../platform/navigation';

export interface CreativePageProps {
  download(name: string, text: string, mime?: string): void | Promise<void>;
  downloadBytes(name: string, bytes: Uint8Array, mime: string): void | Promise<void>;
}

// 原件和编辑副本走同一系统文件出口。先检查体积，避免把过大的二进制送入桥。
export const MAX_EXPORT_BYTES = MAX_FILE_BYTES;
export function checkExportSize(size: number) {
  if (size > MAX_EXPORT_BYTES) throw new Error('单个文件超过 8 MiB，请精简内容或缩小图片后重试。');
}

export function useCreativeGuard(message: string) {
  const dirty = useRef(false);
  const busy = useRef(false);
  useLeaveGuard(() => dirty.current || busy.current, message);
  const onBusyChange = useCallback((value: boolean) => { busy.current = value; }, []);
  const onDirtyChange = useCallback((value: boolean) => { dirty.current = value; }, []);
  return { onBusyChange, onDirtyChange };
}
