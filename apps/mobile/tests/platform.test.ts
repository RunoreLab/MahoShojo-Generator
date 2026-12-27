import { describe, expect, it } from 'vitest';
import { mobile, runtime, unwrap } from '../src/platform/bridge';
import { toBase64, MAX_FILE_BYTES } from '../src/platform/files';
import { resolveProductPath } from '../src/platform/navigation';

describe('移动端宿主边界', () => {
  it('浏览器预览不会假装连接到设备或导出成功', async () => {
    expect(runtime()).toBe('browser');
    await expect(mobile('cardList')).rejects.toThrow('Android');
    expect(unwrap({ ok: true, data: { saved: false } })).toEqual({ saved: false });
    expect(() => unwrap({ ok: true, data: [] })).toThrow('不兼容');
    expect(() => unwrap({ ok: false, error: '拒绝' })).toThrow('拒绝');
    expect(() => unwrap({ ok: false, error: 'x'.repeat(201) })).toThrow('不兼容');
  });

  it('跨分块二进制保持字节一致，超限不得进入桥', () => {
    for (const n of [0, 1, 24575, 24576, 24577, 50000]) {
      const bytes = Uint8Array.from({ length: n }, (_, i) => i % 251);
      expect(toBase64(bytes)).toBe(Buffer.from(bytes).toString('base64'));
    }
    expect(() => toBase64(new Uint8Array(MAX_FILE_BYTES + 1))).toThrow('8 MiB');
  });

  it('路由允许产品路径、筛选与同页片段，拒绝外部来源、反斜杠和控制符', () => {
    expect(resolveProductPath('/', '/encyclopedia?q=abc')).toBe('/encyclopedia?q=abc');
    expect(resolveProductPath('/a?q=x#y', '#next')).toBe('/a?q=x#next');
    for (const url of ['//example.org', '/\\example.org', 'https://example.org', 'javascript:void(0)', '/\t/foo']) {
      expect(resolveProductPath('/a', url)).toBeNull();
    }
  });
});
