// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { BulkAnswerTools, QuestionnaireAnswerExportPanel } from '../src/details-controls/index';
import type { QuestionnaireAnswerMatchTarget } from '@mahoshojo/domain/questionnaire';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  root = createRoot(container);
});

afterEach(() => act(() => root.unmount()));

const render = (node: ReactNode) => act(() => root.render(node));

const targets: QuestionnaireAnswerMatchTarget[] = [
  { key: 'q::1', index: 0, question: '第一题', questionId: 'MG-1' },
  { key: 'q::2', index: 1, question: '第二题', questionId: 'MG-2' },
];

const setTextarea = async (value: string) => {
  const textarea = container.querySelector('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, value);
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

const button = (text: string) => [...container.querySelectorAll('button')].find((item) => item.textContent === text)!;
const click = (text: string) => act(() => button(text).click());
const select = async (label: string, value: string) => {
  const field = [...container.querySelectorAll('label')].find((item) => item.textContent === label)!.control as HTMLSelectElement;
  await act(async () => {
    field.value = value;
    field.dispatchEvent(new Event('change', { bubbles: true }));
  });
};

describe('BulkAnswerTools shared handlers', () => {
  test('bulk fill parses Q/A text, applies by visible index and reports stats', async () => {
    const onApply = vi.fn();
    const onInfo = vi.fn();
    render(
      <BulkAnswerTools
        targets={targets}
        answersByKey={{}}
        onApplyAnswers={onApply}
        onInfo={onInfo}
        open
      />,
    );
    await setTextarea('Q1: 第一题\nA: 守护\nQ2: 第二题\nA: 蓝');
    await act(async () => {
      [...container.querySelectorAll('button')].find((b) => b.textContent === '填充')!.click();
    });
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply.mock.calls[0]![0]).toMatchObject({ 'q::1': '守护', 'q::2': '蓝' });
    expect(onInfo.mock.calls[0]![0]).toContain('成功填充了 2 个答案');
  });

  test('bulk fill reports unrecognized input via onError and keeps state', async () => {
    const onApply = vi.fn();
    const onError = vi.fn();
    render(
      <BulkAnswerTools
        targets={targets}
        answersByKey={{}}
        onApplyAnswers={onApply}
        onError={onError}
        open
      />,
    );
    await setTextarea('   ');
    await act(async () => {
      [...container.querySelectorAll('button')].find((b) => b.textContent === '填充')!.click();
    });
    expect(onApply).not.toHaveBeenCalled();
    expect(onError.mock.calls[0]![0]).toContain('未识别到可填充的答案');
  });

  test('character card import applies entries through file input with merge mode', async () => {
    const onApply = vi.fn();
    const onInfo = vi.fn();
    render(
      <BulkAnswerTools
        targets={targets}
        answersByKey={{ 'q::1': '已有答案' }}
        onApplyAnswers={onApply}
        onInfo={onInfo}
        open
      />,
    );
    const file = new File(
      [JSON.stringify({ userAnswers: [{ question: '第一题', answer: '导入答案' }, { question: '第二题', answer: '第二答案' }] })],
      'card.json',
      { type: 'application/json' },
    );
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    await act(async () => {
      Object.defineProperty(input, 'files', { value: [file], configurable: true });
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(onApply).toHaveBeenCalledTimes(1);
    // 默认 fill-empty：已有答案保留，空题导入。
    expect(onApply.mock.calls[0]![0]).toMatchObject({ 'q::1': '已有答案', 'q::2': '第二答案' });
    expect(onInfo.mock.calls[0]![0]).toContain('已从角色卡 userAnswers导入问卷答案');
  });

  test('清晰输入一次填空，有答案的题保留原值', async () => {
    const onApply = vi.fn();
    const onInfo = vi.fn();
    render(<BulkAnswerTools targets={targets} answersByKey={{ 'q::1': '已有' }} onApplyAnswers={onApply} onInfo={onInfo} open />);
    await setTextarea('新名字\n魔法');
    await click('填充');
    expect(onApply).toHaveBeenCalledExactlyOnceWith({ 'q::1': '已有', 'q::2': '魔法' });
    expect(onInfo.mock.lastCall?.[0]).toContain('保留已有 1 条');
  });

  test('明确选择覆盖后才提供确认，已有答案在预览期间变化时重新核对', async () => {
    const onApply = vi.fn();
    const onError = vi.fn();
    const page = (name: string) => (
      <BulkAnswerTools targets={targets} answersByKey={{ 'q::1': name }} onApplyAnswers={onApply} onError={onError} open />
    );
    render(page('已有原值'));
    await setTextarea('新的名字');
    await select('填充方式', 'overwrite');
    await click('填充');
    expect(onApply).not.toHaveBeenCalled();
    expect(container.querySelector('[aria-label="预览题目和答案"]')?.textContent).toContain('覆盖已有答案');
    render(page('刚编辑的值'));
    await click('确认填充');
    expect(onApply).not.toHaveBeenCalled();
    expect(onError.mock.lastCall?.[0]).toContain('已有答案已变化');
    await click('确认填充');
    expect(onApply).toHaveBeenCalledExactlyOnceWith({ 'q::1': '新的名字' });
  });

  test('数字键有歧义时要求选起点，提供题目预览后才能确认', async () => {
    const onApply = vi.fn();
    render(<BulkAnswerTools targets={targets} answersByKey={{}} onApplyAnswers={onApply} open />);
    await setTextarea('{"1":"有歧义的答案"}');
    await click('填充');
    expect(button('确认填充').disabled).toBe(true);
    expect(onApply).not.toHaveBeenCalled();
    await select('数字键 JSON 编号起点', '0');
    expect(container.querySelector('[aria-label="预览题目和答案"]')?.textContent).toContain('第二题');
    await click('确认填充');
    expect(onApply).toHaveBeenCalledExactlyOnceWith({ 'q::2': '有歧义的答案' });
  });

  test('零匹配保留输入，显式隐藏题需确认并按身份写入', async () => {
    const onApply = vi.fn();
    const onError = vi.fn();
    render(<BulkAnswerTools targets={targets} indexFallbackTargets={targets.slice(0, 1)}
      answersByKey={{}} onApplyAnswers={onApply} onError={onError} open />);
    const raw = 'Q1: 旧问卷题目\nA: 原文';
    await setTextarea(raw);
    await click('填充');
    expect(container.querySelector('textarea')?.value).toBe(raw);
    expect(button('确认填充').disabled).toBe(true);
    expect(onError.mock.lastCall?.[0]).toContain('未识别到可填充的答案');
    await setTextarea('{"answersByKey":{"q::2":"隐藏题答案"}}');
    await click('填充');
    expect(container.querySelector('[aria-label="预览题目和答案"]')?.textContent).toContain('第二题当前隐藏');
    expect(onApply).not.toHaveBeenCalled();
    await click('确认填充');
    expect(onApply).toHaveBeenCalledExactlyOnceWith({ 'q::2': '隐藏题答案' });
  });

  test('草稿待恢复时入口和原因可见，填写与清档均不可用', () => {
    render(<BulkAnswerTools targets={targets} answersByKey={{}} onApplyAnswers={vi.fn()} onClearDraft={vi.fn()}
      open disabledReason="处理待恢复草稿后即可填写。" />);
    const toggle = button('一键填充答案');
    const reason = [...container.querySelectorAll('p')].find((item) => item.id === toggle.getAttribute('aria-describedby'));
    expect(reason?.textContent).toBe('处理待恢复草稿后即可填写。');
    expect(button('填充').disabled).toBe(true);
    expect(button('清空存档').disabled).toBe(true);
    expect(container.querySelector('textarea')?.disabled).toBe(true);
  });

  test('可下载只有隐藏题答案的 JSON，并从文件回灌完整正文', async () => {
    const download = vi.fn();
    const answer = '  第一行\nQ2：台词\nA：仍是正文\n';
    render(<QuestionnaireAnswerExportPanel variant="app" title="备份" filenameBase="问卷备份"
      hasContent={false} buildContent={() => ''} backupTargets={targets} answersByKey={{ 'q::2': answer }} downloadText={download} />);
    expect(button('下载 TXT').disabled).toBe(true);
    await click('下载 JSON 备份');
    expect(download.mock.lastCall?.[0]).toBe('问卷备份.json');
    const raw = download.mock.lastCall?.[1];
    expect(JSON.parse(raw).answerEntries[0].answer).toBe(answer);

    const onApply = vi.fn();
    render(<BulkAnswerTools targets={targets} indexFallbackTargets={[targets[0]!]} answersByKey={{}} onApplyAnswers={onApply} open />);
    const fileMode = container.querySelector<HTMLSelectElement>('select[aria-label="导入合并方式"]')!;
    await act(async () => {
      fileMode.value = 'overwrite';
      fileMode.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File([raw], '问卷备份.json', { type: 'application/json' });
    await act(async () => {
      Object.defineProperty(input, 'files', { value: [file], configurable: true });
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(container.querySelector('[aria-label="预览题目和答案"]')?.textContent).toContain('当前隐藏');
    expect(onApply).not.toHaveBeenCalled();
    await click('确认填充');
    expect(onApply).toHaveBeenCalledExactlyOnceWith({ 'q::2': answer });
    expect(container.querySelector<HTMLSelectElement>('select[id$="-format"]')?.value).toBe('auto');
    expect(container.querySelector<HTMLSelectElement>('select[id$="-merge"]')?.value).toBe('fill-empty');
    await setTextarea('文件导入后的普通粘贴');
    await click('填充');
    expect(onApply.mock.lastCall?.[0]).toEqual({ 'q::1': '文件导入后的普通粘贴' });
  });
});
