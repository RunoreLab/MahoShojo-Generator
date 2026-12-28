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

// 开发机可独立运行此脚本。由页面的真实提示词生成器和合成卡计算摘要，避免将
// 完整模板嵌入测试服务，也不按“包含某个关键词”接受用户正文。模板更新时复核对应测试。
export const demoMessageDigests = [
  '7b10f44190e410ea68fbd43c7ba4105cd84091cf00523f3b0b015efa9d85e95c', // 自由生成 lamp
  '5053cea76d02fc3d8f3b507095893cfbe3d2a4be3fe74fbb505a0cf8488b0cff', // 雾桥灯使、巡灯人
  '18e66df49f9f6171c2b7842c6733fdffc151445bc458875eae86fdc025ac508c', // 反向选择
] as const;
export const demoLamp = { name: '雾桥灯使', content: '她会在雨里点燃一盏青灯。' };
const report = [
  '# 桥上的灯\n\n', '巡灯人守在桥的这一端，雾桥灯使守在另一端。', '两人隔着雨幕看不清彼此，只能轮流点亮手里的灯。\n\n',
  '第三次青光亮起时，迷路的小船终于找到了渡口。\n\n', '行动结果：两人共同护送小船靠岸。\n\n', '（本地合成测试战报）',
];

async function responseFor(req: IncomingMessage) {
  const length = Number(req.headers['content-length']);
  const auth = req.headers.authorization;
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions' || req.headers.origin !== undefined ||
    (auth !== undefined && auth !== 'Bearer demo-only') ||
    !Number.isSafeInteger(length) || length <= 0 || length > 8192 ||
    req.headers['content-type']?.split(';')[0].trim() !== 'application/json') return false;
  const parts: Buffer[] = [];
  for await (const chunk of req) parts.push(chunk);
  const body = JSON.parse(Buffer.concat(parts).toString());
  if (body?.model !== 'mock' || body.stream !== true || !Array.isArray(body.messages) ||
      !isDeepStrictEqual(Object.keys(body).sort(), ['messages', 'model', 'stream'])) return false;
  const { messages } = body;
  if (isDeepStrictEqual(messages, [{ role: 'user', content: 'hello' }])) return chunks;
  if (messages.length !== 2 || messages[0]?.role !== 'system' || messages[1]?.role !== 'user') return false;
  const normalized = messages.map(({ role, content }: { role: string; content: string }) => ({ role, content }));
  if (!isDeepStrictEqual(messages, normalized)) return false;
  const digest = createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
  if (digest === demoMessageDigests[0]) return [JSON.stringify(demoLamp)];
  if (digest === demoMessageDigests[1] || digest === demoMessageDigests[2]) return report;
  return false;
}

export function createFixture(log: (event: string) => void, intervalMs = 100, pauseMs = 0) {
  let count = 0;
  const server = createServer({ requestTimeout: 5000, headersTimeout: 5000 }, async (req, res) => {
    const reply = await responseFor(req).catch(() => false as const);
    if (!reply) {
      log('拒绝不符合夹具的请求');
      res.writeHead(400, { Connection: 'close' }).end();
      return;
    }
    const id = ++count;
    log('开始 ' + id + (req.headers.authorization ? ' · 测试凭据匹配' : ' · 无凭据'));
    const closed = new AbortController();
    res.on('close', () => {
      closed.abort();
      log((res.writableFinished ? '已发送全部内容 ' : '客户端断开 ') + id);
    });
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'close' });
    // 单段的自由生成在第一段前等，多段的随笔和战报在第一段后等。正文和分段完全不变。
    const pauseAt = reply.length === 1 ? 0 : 1;
    for (const [index, content] of reply.entries()) {
      if (res.destroyed) return;
      if (pauseMs > 0 && index === pauseAt) {
        if (index === 0) res.flushHeaders();
        log('暂停输出 ' + id);
        try {
          await delay(pauseMs, undefined, { signal: closed.signal });
        } catch (error) {
          if (closed.signal.aborted) return;
          throw error;
        }
        if (res.destroyed) return;
        log('继续输出 ' + id);
      }
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\r\n\r\n');
      if (intervalMs) await delay(intervalMs);
    }
    if (!res.destroyed) res.end('data: [DONE]\n\n');
  });
  server.maxConnections = 4;
  return server;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const pause = args.length === 1 && args[0] === '--pause';
  if (args.length && !pause) throw new Error('用法：node fixture-direct.ts [--pause]');
  const server = createFixture(console.log, 100, pause ? 40_000 : 0);
  server.on('error', () => {
    console.error('本机验证服务无法启动，请检查 37453 端口。');
    process.exitCode = 1;
  });
  server.listen(37453, '127.0.0.1', () => {
    console.log('已启动 http://127.0.0.1:37453/v1 · 模型 mock · 随笔输入 hello · 仅使用 demo-only 或留空');
    console.log('自由生成输入 lamp · 与样本巡灯人组队测试普通战斗 · 仅接受约定的合成请求');
    if (pause) console.log('每次请求暂停 40 秒 · 随笔和普通战斗在首段后，自由生成在首段前');
    console.log('随笔期望导出 ' + expected.bytes + ' 字节，SHA-256 ' + expected.sha256);
  });
}
