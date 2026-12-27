// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { LocalImageAsset, LocalImagePage } from '@mahoshojo/contracts/local-image-assets';
import type { LocalImagesHost } from '../src/local-images';
import { ArtPicker, CardArt, RpgArtProvider, artId, type RpgArtGeneratorProps } from '../src/rpg/Art';
import { createRpgProtection } from '../src/rpg/useSession';

const bytes = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a4V8AAAAASUVORK5CYII=', 'base64'));
const asset: LocalImageAsset = {
  id: 'image-' + 'a'.repeat(64), schemaVersion: 1, digest: 'sha256:' + 'a'.repeat(64), title: '水晶',
  width: 1, height: 1, byteLength: bytes.length, mimeType: 'image/png', source: 'uploaded',
  createdAt: '2026-12-27T00:00:00.000Z', deletedAt: null,
};
const makeHost = () => ({
  store: {
    list: vi.fn(async (): Promise<LocalImagePage> => ({ items: [asset], nextCursor: null })),
    save: vi.fn(async () => ({ asset, outcome: 'stored' as const })),
    read: vi.fn(async () => bytes),
    remove: vi.fn(), purge: vi.fn(), restore: vi.fn(),
  },
  exportImage: vi.fn(),
}) satisfies LocalImagesHost;
const protection = { current: createRpgProtection() };
const id = artId({ card: { id: 'M03' } }, { id: 'dispel' });
const key = 'mahoshojo.rpg.art.v1.' + id;
const revoke = vi.fn();
const decode = vi.fn(async () => ({ width: 1, height: 1, close: vi.fn() }));
let host: ReturnType<typeof makeHost>;
let root: Root;
let node: HTMLDivElement;

function render(Generator?: (props: RpgArtGeneratorProps) => React.ReactNode) {
  root.render(<RpgArtProvider host={host} protection={protection} Generator={Generator}>
    <CardArt id={id} kind="dispel" />
    <CardArt id={id} kind="dispel" />
    <CardArt id="M01:dispel" kind="dispel" />
    <ArtPicker id={id} kind="dispel" name="断咒" />
  </RpgArtProvider>);
}

const button = (name: string) => [...document.querySelectorAll('button')].find(el =>
  el.textContent?.trim() === name || el.getAttribute('aria-label') === name)!;
const click = (name: string) => act(async () => button(name).click());
const upload = async (data = bytes) => {
  const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
  Object.defineProperty(input, 'files', { configurable: true, value: [{ size: data.length, arrayBuffer: async () => data.buffer }] });
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('createImageBitmap', decode);
  let next = 0;
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = () => 'blob:picture-' + (++next);
    static revokeObjectURL = revoke;
  });
  localStorage.clear();
  host = makeHost();
  protection.current = createRpgProtection();
  node = document.createElement('div');
  document.body.append(node);
  root = createRoot(node);
});
afterEach(() => {
  act(() => root.unmount());
  node.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});

it('默认插图无网络或图库开销，预览后按角色和牌编号应用，移除偏好时释放共享原图', async () => {
  await act(async () => render());
  expect(node.querySelectorAll('radialGradient')).toHaveLength(3);
  expect(host.store.list).not.toHaveBeenCalled();
  await click('更换断咒的插图');
  const select = document.querySelector('select')!;
  await act(async () => { select.value = asset.id; select.dispatchEvent(new Event('change', { bubbles: true })); });
  await click('靠上');
  expect(localStorage.length).toBe(0);
  await click('使用这张图');
  expect(localStorage.getItem(key)).toBe(asset.id + '/top');
  expect(node.querySelectorAll('img.object-top')).toHaveLength(2);
  expect(host.store.read).toHaveBeenCalledTimes(2);
  expect(host.store.list).toHaveBeenLastCalledWith({ view: 'active', cursor: 'image-' + 'a'.repeat(63) + '9', limit: 1 });
  expect(revoke).toHaveBeenCalledWith('blob:picture-1');
  await click('换图');
  await click('恢复默认');
  expect(revoke).toHaveBeenCalledWith('blob:picture-2');
  expect(localStorage.length).toBe(0);
  expect(node.querySelector('img')).toBeNull();
  expect(host.store.remove).not.toHaveBeenCalled();
});

it('拒绝把 URL 或回收站记录当作牌面，图片缺失时保留默认图', async () => {
  localStorage.setItem(key, 'https://example.invalid/picture/center');
  await act(async () => render());
  expect(host.store.list).not.toHaveBeenCalled();
  host.store.list.mockResolvedValue({ items: [{ ...asset, deletedAt: asset.createdAt }], nextCursor: null });
  localStorage.setItem(key, asset.id + '/center');
  await act(async () => { window.dispatchEvent(new Event('storage')); });
  expect(host.store.read).not.toHaveBeenCalled();
  expect(node.querySelectorAll('radialGradient')).toHaveLength(3);
  expect(node.querySelector('img')).toBeNull();
});

it('上传先核验解码再确认保存，拒绝伪造文件，写入结果未知时不改偏好或重发', async () => {
  await act(async () => render());
  await click('换图');
  await upload(new TextEncoder().encode('<svg/>'));
  expect(decode).not.toHaveBeenCalled();
  expect(document.querySelector('[role=alert]')?.textContent).toContain('静态');
  await upload();
  expect(decode).toHaveBeenCalledOnce();
  expect(host.store.save).not.toHaveBeenCalled();
  host.store.save.mockRejectedValueOnce(new Error('lost'));
  await act(async () => { button('存入本地图库并使用').click(); button('存入本地图库并使用').click(); });
  expect(host.store.save).toHaveBeenCalledOnce();
  expect(localStorage.length).toBe(0);
  expect(document.querySelector('[role=alert]')?.textContent).toContain('尚未确认');
  expect(protection.current.writing).toBe(false);
  await click('存入本地图库并使用');
  expect(host.store.save).toHaveBeenLastCalledWith('历练 · 断咒', bytes);
  expect(localStorage.getItem(key)).toBe(asset.id + '/center');
});

it('生图入口只由用户展开，等待、待核实及未保存的生成结果均受保护', async () => {
  let controls!: RpgArtGeneratorProps;
  const tool = vi.fn((props: RpgArtGeneratorProps) => { controls = props; return null; });
  await act(async () => render(tool));
  await click('换图');
  expect(tool).not.toHaveBeenCalled();
  await click('用 AI 生成插图');
  expect(controls.prompt).toContain('断咒');
  await act(async () => controls.onBusy(true));
  expect(protection.current.generating).toBe(true);
  await click('关闭对话框');
  expect(document.querySelector('[role=dialog]')).toBeTruthy();
  await act(async () => { controls.onPending(true); controls.onBusy(false); });
  expect(protection.current.editing).toBe(true);
  await act(async () => {
    controls.onBusy(true);
    await controls.onImage({ size: bytes.length, arrayBuffer: async () => bytes.buffer } as Blob, new AbortController().signal);
    controls.onBusy(false);
    controls.onPending(false);
  });
  expect(host.store.save).not.toHaveBeenCalled();
  expect(protection.current.editing).toBe(true);
  vi.spyOn(window, 'confirm').mockReturnValueOnce(false);
  await click('关闭对话框');
  expect(document.querySelector('[role=dialog]')).toBeTruthy();
  await click('存入本地图库并使用');
  expect(protection.current).toEqual(createRpgProtection());
  expect(localStorage.getItem(key)).toBe(asset.id + '/center');
});

it('生成图解码期间停止等待，迟到结果不能覆盖预览或写入图库', async () => {
  let controls!: RpgArtGeneratorProps;
  await act(async () => render(props => { controls = props; return null; }));
  await click('换图');
  await click('用 AI 生成插图');
  const stop = new AbortController();
  await act(async () => {
    const result = controls.onImage({ size: bytes.length, arrayBuffer: async () => bytes.buffer } as Blob, stop.signal);
    stop.abort();
    await expect(result).rejects.toThrow('停止等待');
  });
  expect(document.querySelector('img')).toBeNull();
  expect(button('使用这张图').disabled).toBe(true);
  expect(host.store.save).not.toHaveBeenCalled();
});

it('设备存储不可写时保留弹窗和原设置，不另存或删除图库资产', async () => {
  await act(async () => render());
  await click('换图');
  const select = document.querySelector('select')!;
  await act(async () => { select.value = asset.id; select.dispatchEvent(new Event('change', { bubbles: true })); });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new Error('denied'); });
  await click('使用这张图');
  expect(document.querySelector('[role=alert]')?.textContent).toContain('存储权限');
  expect(document.querySelector('[role=dialog]')).toBeTruthy();
  expect(localStorage.length).toBe(0);
  expect(host.store.save).not.toHaveBeenCalled();
  expect(host.store.remove).not.toHaveBeenCalled();
});
