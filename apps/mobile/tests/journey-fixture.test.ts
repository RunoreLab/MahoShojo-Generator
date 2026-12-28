import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { expect, it, vi } from 'vitest';
import { createFixture, demoLamp, demoMessageDigests } from '../scripts/fixture-direct';
import patrol from '../scripts/maho-fixture.json';
import { battleMessages, emptyBattle, readFighters } from '../src/pages/battle/input';
import { generateFree } from '../src/pages/free/generation';
import { inspectJsonCard } from '../src/platform/archive';
import * as direct from '../src/platform/direct';

async function buildDemo() {
  const spy = vi.spyOn(direct, 'generateDirect').mockResolvedValueOnce(JSON.stringify(demoLamp));
  try {
    const generated = await generateFree({
      prompt: 'lamp', schema: 'general', mode: 'non-stream', language: 'zh-CN', attachments: [],
    }, {
      id: '44444444-4444-4444-8444-444444444444', name: '测试连接', baseUrl: 'http://127.0.0.1:37453/v1',
      model: 'mock', hasKey: true, allowPublicHttp: true,
    }, new AbortController().signal, () => {});
    expect(spy).toHaveBeenCalledOnce();
    const a = await readFighters(generated.record.data, { kind: 'local', id: 'first' }, 0);
    const imported = await inspectJsonCard(new TextEncoder().encode(JSON.stringify(patrol)));
    const b = await readFighters(imported.data, { kind: 'local', id: 'second' }, 1);
    const withRoster = (roster: typeof a) => battleMessages({ ...emptyBattle(), roster });
    return [spy.mock.calls[0][0], withRoster([...a, ...b]), withRoster([...b, ...a])];
  } finally {
    spy.mockRestore();
  }
}

it.each([0, 20])('暂停 %i 毫秒时只对指定的自由生成和两种选角顺序返回合成卡及战报', async (pauseMs) => {
  const cases = await buildDemo();
  // 如果提示词升级后此处报错，先核对权限、字段和内容，再更新夹具允许的合成摘要。
  expect(cases.map(messages => createHash('sha256').update(JSON.stringify(messages)).digest('hex'))).toEqual(demoMessageDigests);
  const events: string[] = [];
  const server = createFixture(event => events.push(event), 0, pauseMs);
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('没有监听回环端口');
    const send = (messages: unknown[]) => fetch('http://127.0.0.1:' + address.port + '/v1/chat/completions', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer demo-only' },
      body: JSON.stringify({ model: 'mock', stream: true, messages }),
    });
    for (const [index, messages] of cases.entries()) {
      const response = await send(messages);
      expect(response.status).toBe(200);
      const frames = (await response.text()).replaceAll('\r\n', '\n').trim().split('\n\n');
      expect(frames.pop()).toBe('data: [DONE]');
      const body = frames.map(frame => JSON.parse(frame.slice(6)).choices[0].delta.content).join('');
      if (index === 0) expect(JSON.parse(body)).toEqual(demoLamp);
      else expect(body).toContain('两人共同护送小船靠岸');
      const extra = [...messages];
      extra[1] = { ...extra[1], content: extra[1].content + '禁止记录的额外正文' };
      expect((await send(extra)).status).toBe(400);
      expect((await send([{ ...messages[0], extra: '禁止记录的其他字段' }, messages[1]])).status).toBe(400);
    }
    expect(events.filter(event => event.startsWith('开始'))).toHaveLength(3);
    expect(events.filter(event => event.startsWith('暂停') || event.startsWith('继续'))).toEqual(
      pauseMs ? [1, 2, 3].flatMap(id => ['暂停输出 ' + id, '继续输出 ' + id]) : [],
    );
    expect(events.join('')).not.toMatch(/禁止记录|demo-only|青灯|巡灯人/);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});
