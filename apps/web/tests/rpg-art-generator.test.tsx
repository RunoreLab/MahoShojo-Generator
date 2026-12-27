// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RpgArtGenerator } from '@/components/rpg/RpgArtGenerator';

let root: Root;
let host: HTMLDivElement;
const image = 'https://images.modelscope.cn/output.png';
const generated = () => Response.json({ data: { generateUuid: 'rpg-task' } });
const done = (url = image) => Response.json({ taskStatus: 'SUCCEED', outputImages: [url] });
const onImage = vi.fn(async (_blob: Blob) => {});
const onBusy = vi.fn();
const onPending = vi.fn();
const button = (text: string) => [...host.querySelectorAll('button')].find(element => element.textContent?.includes(text))!;
const click = async (text: string) => act(async () => button(text).click());

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.clear(); sessionStorage.clear();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<RpgArtGenerator prompt="流星" disabled={false} onImage={onImage} onBusy={onBusy} onPending={onPending} />));
  const input = host.querySelector('input[type=password]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Bearer local-sample');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it('双击一次提交，查询中断只恢复原任务，原图下载不附带授权或来源，令牌不持久化', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(generated()).mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(done()).mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3])));
  vi.stubGlobal('fetch', fetch);
  await act(async () => { button('生成插图').click(); button('生成插图').click(); });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain('rpg-task');
  expect(onPending).toHaveBeenLastCalledWith(true);
  expect(button('生成插图')).toBeUndefined();
  await click('继续查询原任务');
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/tachie/generate', '/api/tachie/status', '/api/tachie/status', image]);
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({
    source: 'modelscope', prompt: '流星', modelscopeToken: 'local-sample', modelscopeSize: '1664x928',
  });
  expect(JSON.parse(fetch.mock.calls[2][1].body)).toEqual({ source: 'modelscope', modelscopeToken: 'local-sample', generateUuid: 'rpg-task' });
  expect(fetch.mock.calls[3][1]).toEqual({ signal: expect.any(AbortSignal), credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' });
  expect(onImage).toHaveBeenCalledOnce();
  expect(onImage.mock.calls[0][0].size).toEqual(3);
  expect(onBusy.mock.calls).toEqual([[true], [false], [true], [false]]);
  expect(onPending).toHaveBeenLastCalledWith(false);
  expect(localStorage.length + sessionStorage.length).toBe(0);
});

it('停止查询会中止请求并保留任务编号', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(generated()).mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  }));
  vi.stubGlobal('fetch', fetch);
  await click('生成插图');
  expect(onBusy).toHaveBeenLastCalledWith(true);
  await click('停止等待');
  expect(fetch.mock.calls[1][1].signal.aborted).toBe(true);
  expect(onBusy).toHaveBeenLastCalledWith(false);
  expect(button('继续查询原任务')).toBeDefined();
  expect(host.textContent).toContain('rpg-task');
  expect(onImage).not.toHaveBeenCalled();
});

it('提交未知时阻止隐式重试，不展示未经筛选的上游异常', async () => {
  const fetch = vi.fn().mockRejectedValueOnce(new Error('local-sample'));
  vi.stubGlobal('fetch', fetch);
  await click('生成插图');
  expect(fetch).toHaveBeenCalledOnce();
  expect(button('生成插图')).toBeUndefined();
  expect(button('继续查询原任务')).toBeUndefined();
  expect(host.textContent).not.toContain('local-sample');
  expect(host.textContent).toContain('先核实');
});

it.each(['javascript:alert(1)', 'http://images.modelscope.cn/a', 'https://images.modelscope.cn.example.com/a',
  'https://example.com/a', 'https://secret@images.modelscope.cn/a', 'https://images.modelscope.cn:1234/a'])('拒绝意外图片地址 %s', async url => {
  const fetch = vi.fn().mockResolvedValueOnce(generated()).mockResolvedValueOnce(done(url));
  vi.stubGlobal('fetch', fetch);
  await click('生成插图');
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(onImage).not.toHaveBeenCalled();
  expect(host.querySelector('a')).toBeNull();
  expect(button('继续查询原任务')).toBeTruthy();
});

it('超出本地图片预算时不给预览，保留原任务与下载入口', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(generated()).mockResolvedValueOnce(done())
    .mockResolvedValueOnce(new Response(new Uint8Array(10 * 1024 * 1024 + 1)));
  vi.stubGlobal('fetch', fetch);
  await click('生成插图');
  expect(onImage).not.toHaveBeenCalled();
  expect(host.querySelector('a')?.href).toBe(image);
  expect(button('继续查询原任务')).toBeTruthy();
});

it('解码期间停止等待会传递中止信号，保留原任务，避免静默重发', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(generated()).mockResolvedValueOnce(done())
    .mockResolvedValueOnce(new Response(new Uint8Array([1])));
  vi.stubGlobal('fetch', fetch);
  let finish!: () => void;
  onImage.mockImplementationOnce(async () => new Promise<void>(resolve => { finish = resolve; }));
  await click('生成插图');
  await click('停止等待');
  await act(async () => finish());
  expect(onImage).toHaveBeenCalledWith(expect.any(Blob), expect.objectContaining({ aborted: true }));
  expect(button('继续查询原任务')).toBeTruthy();
  expect(onPending).toHaveBeenLastCalledWith(true);
  expect(fetch).toHaveBeenCalledTimes(3);
});
