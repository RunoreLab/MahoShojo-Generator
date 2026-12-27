import { afterEach, expect, it, vi } from 'vitest';
import * as bridge from '../src/platform/bridge';
import { handlePendingExport, inspectExport } from '../src/platform/export-recovery';
import { exportFile, MAX_FILE_BYTES } from '../src/platform/files';

const draft = { id: '63f384ad-10be-4d3b-88bb-798307f3758b', name: '随笔.txt', byteLength: 12, unreadable: false };
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('恢复时仅查询元数据，重新选址只按 ID 执行，取消重选不自动丢弃', async () => {
  const invoke = vi.spyOn(bridge, 'mobile').mockResolvedValueOnce({ pending: { ...draft, uri: 'private', bytes: 'private' } })
    .mockResolvedValueOnce({ saved: false }).mockResolvedValueOnce({ saved: true });
  expect(await inspectExport()).toEqual(draft);
  expect(await handlePendingExport(draft, false)).toBe('cancelled');
  expect(await handlePendingExport(draft, false)).toBe('saved');
  expect(invoke.mock.calls).toEqual([['pendingExport'], ['retryExport', { id: draft.id }], ['retryExport', { id: draft.id }]]);
});

it('损坏时只允许丢弃准确匹配的暂存，不能按路径操作', async () => {
  const damaged = { ...draft, unreadable: true };
  const invoke = vi.spyOn(bridge, 'mobile').mockResolvedValue({ discarded: true });
  await expect(handlePendingExport(damaged, false)).rejects.toThrow('无法确认');
  await expect(handlePendingExport({ ...damaged, id: '../old' }, true)).rejects.toThrow('无法确认');
  expect(await handlePendingExport(damaged, true)).toBe('discarded');
  expect(invoke.mock.calls).toEqual([['discardExport', { id: draft.id }]]);
});

it.each([{ id: 'id' }, { name: '../test' }, { byteLength: 1.1 }, { byteLength: MAX_FILE_BYTES + 1 }, { unreadable: null }])(
  '拒绝格式错误的暂存元数据 %#', async fields => {
    vi.spyOn(bridge, 'mobile').mockResolvedValueOnce({ pending: { ...draft, ...fields } });
    await expect(inspectExport()).rejects.toThrow('无法确认');
  },
);

it('写入未确认时要求刷新暂存，正常取消和分享不会触发另一次设备操作', async () => {
  const window = new EventTarget();
  vi.stubGlobal('window', window);
  const refresh = vi.fn();
  window.addEventListener('mobileexportpending', refresh);
  const invoke = vi.spyOn(bridge, 'mobile').mockResolvedValueOnce({ saved: false })
    .mockResolvedValueOnce({ opened: true }).mockResolvedValueOnce({});
  const args = ['作品.txt', new Uint8Array(1), 'text/plain'] as const;
  expect(await exportFile(...args)).toBe(false);
  expect(await exportFile(...args, true)).toBe(true);
  expect(refresh).not.toHaveBeenCalled();
  await expect(exportFile(...args)).rejects.toThrow('未能确认');
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledTimes(3);
});
