// @vitest-environment jsdom

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ArenaRoomHostRuntimeGenerationSchema } from '@mahoshojo/contracts/arena-room';

import AdjudicatorEditor from '@/components/AdjudicatorEditor';
import type { AdjudicatorEvent } from '@/types/arena';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('AdjudicatorEditor 连锁事件删除', () => {
  it.each([
    { field: 'onSuccess', label: '成功', type: 'binary' },
    { field: 'onFailure', label: '失败', type: 'binary' },
    { field: 'chainedEvent', label: '结果1', type: 'custom' },
  ] as const)('添加并删除 $field 后同步输出可用于多人生成的事件，且不改写输入', async ({ field, label, type }) => {
    const initialEvents: AdjudicatorEvent[] = [{
      id: 'root-event',
      description: '触发判定',
      type,
      probability: 50,
      ...(type === 'custom' ? {
        outcomes: [{ id: 'outcome-1', name: '结果1', probability: 100 }],
      } : {}),
    }];
    const initialSnapshot = JSON.parse(JSON.stringify(initialEvents));
    const onEventsChange = vi.fn<(events: AdjudicatorEvent[]) => void>();
    await act(async () => root.render(
      <AdjudicatorEditor events={initialEvents} onEventsChange={onEventsChange} />,
    ));
    expect(onEventsChange).not.toHaveBeenCalled();

    const addButton = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === `+ 添加【${label}】后续事件`,
    );
    if (!addButton) throw new Error('后续事件添加按钮缺失');
    await act(async () => addButton.click());

    expect(onEventsChange).toHaveBeenCalledTimes(1);
    const addedEvents = onEventsChange.mock.calls[0][0];
    const addedOwner = field === 'chainedEvent' ? addedEvents[0].outcomes![0] : addedEvents[0];
    expect(addedOwner).toHaveProperty(field);
    expect(initialEvents).toStrictEqual(initialSnapshot);
    const addedSnapshot = JSON.parse(JSON.stringify(addedEvents));

    await act(async () => root.render(
      <AdjudicatorEditor events={addedEvents} onEventsChange={onEventsChange} />,
    ));
    onEventsChange.mockClear();
    const nestedDescription = container.querySelectorAll('textarea')[1];
    const deleteButton = nestedDescription?.parentElement?.querySelector('button');
    if (!deleteButton) throw new Error('后续事件删除按钮缺失');
    await act(async () => deleteButton.click());

    // 直接验证首次回调，不依赖父组件重新渲染后 useEffect 再次清理。
    expect(onEventsChange).toHaveBeenCalledTimes(1);
    const removedEvents = onEventsChange.mock.calls[0][0];
    const removedOwner = field === 'chainedEvent' ? removedEvents[0].outcomes![0] : removedEvents[0];
    expect(Object.prototype.hasOwnProperty.call(removedOwner, field)).toBe(false);
    expect(ArenaRoomHostRuntimeGenerationSchema.safeParse({
      adjudicationEvents: removedEvents,
    }).success).toBe(true);
    expect(removedEvents).toStrictEqual(initialSnapshot);
    expect(addedEvents).toStrictEqual(addedSnapshot);
    expect(initialEvents).toStrictEqual(initialSnapshot);
  });
});

it('手动编辑和增删保留其他结果，仅按要求补差、归一或均分', async () => {
  function Form() {
    const [events, setEvents] = React.useState<AdjudicatorEvent[]>([{ id: 'a', description: '', type: 'binary' }]);
    return <AdjudicatorEditor events={events} onEventsChange={setEvents} />;
  }
  await act(async () => root.render(<Form />));
  const fields = () => [...container.querySelectorAll<HTMLInputElement>('input[inputmode="numeric"]')];
  const values = () => fields().map(field => field.value);
  const click = async (label: string) => {
    const button = [...container.querySelectorAll('button')].find(b => b.textContent === label || b.ariaLabel === label);
    await act(async () => button!.click());
  };
  const edit = async (value: string) => {
    const field = fields()[0];
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  await act(async () => container.querySelectorAll<HTMLInputElement>('input[type=radio]')[1].click());
  expect(values()).toEqual(['50', '50']);
  await edit('');
  expect(values()).toEqual(['', '50']);
  await edit('25');
  await click('+ 添加新结果');
  expect(values()).toEqual(['25', '50', '0']);
  await click('为结果3填入剩余 25%');
  expect(values()).toEqual(['25', '50', '25']);
  await edit('75');
  expect(container.textContent).toContain('概率总和 150%');
  await click('按比例调整至 100%');
  expect(values()).toEqual(['50', '33', '17']);
  await click('平均分配');
  expect(values()).toEqual(['34', '33', '33']);
  await click('删除结果 结果2');
  expect(values()).toEqual(['34', '33']);
  expect(container.textContent).toContain('概率总和 67%');
});

it.each([
  { weights: [], total: 0 },
  { weights: [0, 0], total: 0 },
  { weights: [34, 33], total: 67 },
  { weights: [0.1, 0.2], total: 0.3 },
])('旧配置只提示合计 $total%，不回写概率', async ({ weights, total }) => {
  const events: AdjudicatorEvent[] = [{
    id: 'root', type: 'custom', description: '天气',
    outcomes: weights.map((probability, i) => ({ id: String(i), name: String(i), probability })),
  }];
  const onChange = vi.fn();
  await act(async () => root.render(<AdjudicatorEditor events={events} onEventsChange={onChange} />));
  expect(container.querySelector('[role=status]')?.textContent).toBe(`概率总和 ${total}%`);
  expect(container.textContent).toContain(total ? '按各项所占比例抽取' : '不会命中任何结果');
  expect([...container.querySelectorAll<HTMLInputElement>('input[inputmode=numeric]')].map(field => field.value))
    .toEqual(weights.map(String));
  expect(onChange).not.toHaveBeenCalled();
});
