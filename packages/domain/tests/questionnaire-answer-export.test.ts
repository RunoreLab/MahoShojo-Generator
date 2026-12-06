import { describe, expect, test } from 'vitest';

import {
  buildQuestionnaireAnswerExportText,
  buildQuestionnaireAnswerBackupJson,
  collectQuestionnaireAnswerExportItems,
} from '@mahoshojo/domain/questionnaire-answer-export';
import { matchBulkQuestionnaireAnswers, parseBulkQuestionnaireAnswers } from '@mahoshojo/domain/questionnaire-bulk-parser';
import { buildQuestionnaireAnswerLookup } from '@mahoshojo/domain/questionnaire';

describe('buildQuestionnaireAnswerExportText', () => {
  test('produces the Web backup text shape with questionnaire label', () => {
    const text = buildQuestionnaireAnswerExportText({
      title: '魔法少女问卷答案备份',
      items: [
        { index: 0, question: '信念？', answer: '守护' },
        { index: 2, question: '武器？', answer: '长笛', questionnaireTitle: '附加问卷' },
      ],
      total: 3,
      questionnaireLabel: '默认问卷 + 附加问卷',
      now: new Date('2026-01-02T03:04:05Z'),
    });
    const lines = text.split('\n');
    expect(lines[0]).toBe('【魔法少女问卷答案备份】');
    expect(lines.some((line) => line.startsWith('导出时间：'))).toBe(true);
    expect(lines).toContain('已填写：2 / 3');
    expect(lines).toContain('问卷：默认问卷 + 附加问卷');
    expect(lines).toContain('Q1: 信念？');
    expect(lines).toContain('A: 守护');
    expect(lines).toContain('Q3（附加问卷）: 武器？');
    expect(text.endsWith('A: 长笛')).toBe(true);
  });

  test('omits the questionnaire line when label is empty', () => {
    const text = buildQuestionnaireAnswerExportText({
      title: '备份',
      items: [{ index: 0, question: 'Q', answer: 'A' }],
      total: 1,
    });
    expect(text).not.toContain('问卷：');
  });

  test('exported text re-imports through the bulk parser (qa format)', () => {
    const items = [
      { index: 0, question: '信念？', answer: '守护' },
      { index: 1, question: '颜色？', answer: '蓝色' },
    ];
    const text = buildQuestionnaireAnswerExportText({ title: '备份', items, total: 2 });
    const parsed = parseBulkQuestionnaireAnswers(text, { expectedCount: 2 });
    expect(parsed.format).toBe('qa');
    expect(parsed.entries.filter((entry) => entry.value === '守护')).toHaveLength(1);
    expect(parsed.entries.filter((entry) => entry.value === '蓝色')).toHaveLength(1);
  });
});

describe('collectQuestionnaireAnswerExportItems', () => {
  test('collects only non-empty answers with flow order and title', () => {
    const items = collectQuestionnaireAnswerExportItems(
      [
        { key: 'q1', question: '第一题', questionnaireTitle: '默认' },
        { key: 'q2', question: '第二题' },
        { key: 'q3', question: '第三题' },
      ],
      { q1: '答案一', q2: '   ', q3: '答案三' },
    );
    expect(items).toEqual([
      { index: 0, question: '第一题', answer: '答案一', questionnaireTitle: '默认' },
      { index: 2, question: '第三题', answer: '答案三' },
    ]);
  });
});

test('JSON 备份按稳定身份精确保留多问卷、隐藏题和多行正文', () => {
  const targets = [
    { index: 0, key: 'first::name', questionnaireId: 'alpha', questionId: 'name', question: '姓名' },
    { index: 1, key: 'second::name', questionnaireId: 'beta', questionId: 'name', question: '姓名' },
    { index: 2, key: 'third::name', questionnaireId: 'gamma', questionId: 'name', question: '空题' },
  ];
  const multiline = '  第一行\r\nQ2：正文中的角色台词\r\nA：正文中的回答\r\n';
  const raw = buildQuestionnaireAnswerBackupJson(targets, {
    'first::name': '蔷薇',
    'second::name': multiline,
    'third::name': '  ',
  });
  expect(JSON.parse(raw).answerEntries).toEqual([
    { key: 'first::name', questionnaireId: 'alpha', questionId: 'name', question: '姓名', answer: '蔷薇' },
    { key: 'second::name', questionnaireId: 'beta', questionId: 'name', question: '姓名', answer: multiline },
  ]);
  const visible = [{ ...targets[0]!, index: 0, question: '怎么称呼你？' }];
  const hidden = { ...targets[1]!, index: 1, key: 'beta-reloaded::name' };
  const lookup = buildQuestionnaireAnswerLookup([hidden, ...visible]);
  const backup = parseBulkQuestionnaireAnswers(raw);
  const restored = matchBulkQuestionnaireAnswers(backup.entries, lookup, visible);
  expect(restored.unmatchedEntries).toEqual([]);
  expect(restored.matches.map(({ target, hidden: isHidden, value }) => [target.key, isHidden, value]))
    .toEqual([['first::name', false, '蔷薇'], ['beta-reloaded::name', true, multiline]]);
});
