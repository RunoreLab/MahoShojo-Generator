// 仅在开发机回环口提供确定性的 SSE 夹具。拒绝浏览器跨源、真实密钥与非指定输入。
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import { isDeepStrictEqual } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const paragraph = '北风吹过渡口，守夜人望见远处的灯。小锦收好地图，等同伴登船。🌙\n'.repeat(24);
const chunks = Array.from({ length: 180 }, (_, i) => String(i + 1).padStart(3, '0') + '\n' + paragraph);
chunks.push('最后一行 · 旅途平安\n');
const output = Buffer.from(chunks.join(''));
export const expected = { bytes: output.length, sha256: createHash('sha256').update(output).digest('hex') };

async function accepts(req: IncomingMessage) {
  const length = Number(req.headers['content-length']);
  const auth = req.headers.authorization;
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions' || req.headers.origin !== undefined ||
    (auth !== undefined && auth !== 'Bearer demo-only') ||
    !Number.isSafeInteger(length) || length <= 0 || length > 1024 ||
    req.headers['content-type']?.split(';')[0].trim() !== 'application/json') return false;
  const parts: Buffer[] = [];
  for await (const chunk of req) parts.push(chunk);
  return isDeepStrictEqual(JSON.parse(Buffer.concat(parts).toString()), {
    model: 'mock', stream: true, messages: [{ role: 'user', content: 'hello' }],
  });
}

export function createFixture(log: (event: string) => void, intervalMs = 100) {
  let count = 0;
  const server = createServer({ requestTimeout: 5000, headersTimeout: 5000 }, async (req, res) => {
    const valid = await accepts(req).catch(() => false);
    if (!valid) {
      log('拒绝不符合夹具的请求');
      res.writeHead(400, { Connection: 'close' }).end();
      return;
    }
    const id = ++count;
    log('开始 ' + id + (req.headers.authorization ? ' · 测试凭据匹配' : ' · 无凭据'));
    res.on('close', () => log((res.writableFinished ? '已发送全部内容 ' : '客户端断开 ') + id));
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'close' });
    for (const content of chunks) {
      if (res.destroyed) return;
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\r\n\r\n');
      if (intervalMs) await delay(intervalMs);
    }
    if (!res.destroyed) res.end('data: [DONE]\n\n');
  });
  server.maxConnections = 4;
  return server;
}

if (import.meta.main) {
  const server = createFixture(console.log);
  server.on('error', () => {
    console.error('本机验证服务无法启动，请检查 37453 端口。');
    process.exitCode = 1;
  });
  server.listen(37453, '127.0.0.1', () => {
    console.log('已启动 http://127.0.0.1:37453/v1 · 模型 mock · 随笔输入 hello · 仅使用 demo-only 或留空');
    console.log('期望导出 ' + expected.bytes + ' 字节，SHA-256 ' + expected.sha256);
  });
}
