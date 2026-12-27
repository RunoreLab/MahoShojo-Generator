import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { afterEach, describe, expect, it } from 'vitest';
import { createFixture, expected } from '../scripts/fixture-direct';

const body = JSON.stringify({ model: 'mock', stream: true, messages: [{ role: 'user', content: 'hello' }] });
const logs: string[] = [];
let server: ReturnType<typeof createFixture>;

async function open(interval = 0) {
  logs.length = 0;
  server = createFixture(entry => logs.push(entry), interval);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('没有监听回环端口');
  return 'http://127.0.0.1:' + address.port + '/v1/chat/completions';
}
afterEach(() => { server.close(); server.closeAllConnections(); });

describe('真机回环验证服务', () => {
  it('只接受指定的合成随笔，拒绝额外输入和非示例凭据，日志不记录请求数据', async () => {
    const url = await open();
    const headers = { 'Content-Type': 'application/json' };
    for (const request of [
      { headers, body: body.replace('hello', '不应记录的内容') },
      { headers: { ...headers, Authorization: 'Bearer invalid-credential' }, body },
      { headers: { ...headers, Origin: 'https://example.invalid' }, body },
      { headers, body: 'not-json' },
      { headers, body: 'a'.repeat(1025) },
    ]) expect((await fetch(url, { method: 'POST', ...request })).status).toBe(400);
    expect(logs).toEqual(Array(5).fill('拒绝不符合夹具的请求'));
  });
  it('重组 SSE 正文后与约定的导出摘要逐字节对应', async () => {
    const url = await open();
    const res = await fetch(url, { method: 'POST', body,
      headers: { 'Content-Type': 'application/json; charset=utf-8', Authorization: 'Bearer demo-only' } });
    expect(res.status).toBe(200);
    const frames = (await res.text()).replaceAll('\r\n', '\n').trim().split('\n\n');
    expect(frames.pop()).toBe('data: [DONE]');
    const stream = frames.map(frame => JSON.parse(frame.slice(6)).choices[0].delta.content).join('');
    expect(expected).toEqual({ bytes: 411149, sha256: '3a953946f29255b72b1c58d27a6b894a74d87644bfd4129de48f71ff14407d11' });
    expect(Buffer.byteLength(stream)).toBe(expected.bytes);
    expect(createHash('sha256').update(stream).digest('hex')).toBe(expected.sha256);
    expect(logs).toEqual(['开始 1 · 测试凭据匹配', '已发送全部内容 1']);
  });
  it('在主动取消后观察到客户端关闭且没有重发', async () => {
    const url = await open(20);
    const res = await fetch(url, { method: 'POST', body, headers: { 'Content-Type': 'application/json' } });
    await res.body?.cancel();
    await expect.poll(() => logs).toEqual(['开始 1 · 无凭据', '客户端断开 1']);
  });
});
