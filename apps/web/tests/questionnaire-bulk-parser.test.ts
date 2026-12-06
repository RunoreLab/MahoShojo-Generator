import { describe, expect, it } from 'vitest';
import { matchBulkQuestionnaireAnswers, parseBulkQuestionnaireAnswers } from '@/lib/questionnaire-bulk-parser';
import { buildQuestionnaireAnswerLookup } from '@mahoshojo/domain/questionnaire';

const targets = [
  { index: 0, key: 'alpha::one', question: '你的名字是什么？', questionId: 'one', questionnaireId: 'alpha' },
  { index: 1, key: 'alpha::two', question: '你喜欢什么？', questionId: 'two', questionnaireId: 'alpha' },
  { index: 2, key: 'beta::one', question: '你最擅长什么魔法？', questionId: 'one', questionnaireId: 'beta' },
];

describe('问卷答案粘贴解析器', () => {
  it('能从 Q/A 复制文本中提取答案（含问卷标题与空行分隔）', () => {
    const input = [
      'Q1（基础问卷）: 你叫什么？',
      'A: 小红',
      '',
      'Q2（基础问卷）: 你喜欢什么？',
      'A: 苹果',
    ].join('\n');

    const result = parseBulkQuestionnaireAnswers(input, { expectedCount: 2 });
    expect(result.format).toBe('qa');
    expect(result.entries.map(entry => entry.value)).toEqual(['小红', '苹果']);
    expect(result.entries[0]).toMatchObject({
      question: '你叫什么？',
      questionnaireTitle: '基础问卷',
    });
  });

  it('能保留空答案以避免序号错位（Q/A）', () => {
    const input = ['Q1: 第一题', 'A:', '', 'Q2: 第二题', 'A: 有内容'].join('\n');
    const result = parseBulkQuestionnaireAnswers(input);
    expect(result.format).toBe('qa');
    expect(result.entries.map(entry => entry.value)).toEqual(['', '有内容']);
  });

  it('能根据 Q 序号对齐答案（如 Q1/Q3）', () => {
    const input = [
      'Q1（基础问卷）: 第一题',
      'A: A1',
      '',
      'Q3（基础问卷）: 第三题',
      'A: A3',
    ].join('\n');

    const result = parseBulkQuestionnaireAnswers(input, { expectedCount: 4 });
    expect(result.format).toBe('qa');
    expect(result.entries.map(entry => entry.index)).toEqual([0, 2]);
    expect(result.entries.map(entry => entry.value)).toEqual(['A1', 'A3']);
  });

  it('能保留答案中的多行内容', () => {
    const input = [
      'Q: 形容一下',
      'A: 第一行',
      '第二行',
      '',
      'Q: 再来一个',
      'A: 单行',
    ].join('\n');

    const result = parseBulkQuestionnaireAnswers(input);
    expect(result.entries.map(entry => entry.value)).toEqual(['第一行\n第二行', '单行']);
  });

  it('能解析编号列表（逐行）', () => {
    const input = ['1. 小红', '2) 苹果', '3、香蕉'].join('\n');
    const result = parseBulkQuestionnaireAnswers(input);
    expect(result.entries.map(entry => entry.value)).toEqual(['小红', '苹果', '香蕉']);
  });

  it('能解析 JSON 数组', () => {
    const input = JSON.stringify(['小红', '苹果']);
    const result = parseBulkQuestionnaireAnswers(input);
    expect(result.format).toBe('json');
    expect(result.entries.map(entry => entry.value)).toEqual(['小红', '苹果']);
  });

  it('能解析包含 userAnswers 的 JSON 对象', () => {
    const input = JSON.stringify({ userAnswers: ['小红', '苹果'] });
    const result = parseBulkQuestionnaireAnswers(input);
    expect(result.format).toBe('json');
    expect(result.entries.map(entry => entry.value)).toEqual(['小红', '苹果']);
  });

  it('能保留 JSON 问卷答案对象中的匹配元数据', () => {
    const input = JSON.stringify({
      answerEntries: [
        {
          key: 'scope-1::MG-1',
          question: '你叫什么？',
          answer: '小红',
          questionId: 'MG-1',
          questionnaireId: 'mg-custom',
          questionnaireTitle: '自定义问卷',
        },
      ],
    });
    const result = parseBulkQuestionnaireAnswers(input);
    expect(result.format).toBe('json');
    expect(result.entries[0]).toMatchObject({
      key: 'scope-1::MG-1',
      question: '你叫什么？',
      value: '小红',
      questionId: 'MG-1',
      questionnaireId: 'mg-custom',
      questionnaireTitle: '自定义问卷',
    });
  });

  it('能按问题 id 映射 JSON 对象（如 MG-1/MG-2）', () => {
    const input = JSON.stringify({ 'MG-1': '小红', 'MG-2': '苹果' });
    const result = parseBulkQuestionnaireAnswers(input, { orderedQuestionIds: ['MG-1', 'MG-2'] });
    expect(result.format).toBe('json');
    expect(result.entries.map(entry => entry.value)).toEqual(['小红', '苹果']);
  });

  it('能解析带数字 key 的 JSON 对象', () => {
    const input = JSON.stringify({ 0: '小红', 1: '苹果' });
    const result = parseBulkQuestionnaireAnswers(input);
    expect(result.format).toBe('json');
    expect(result.entries.map(entry => entry.value)).toEqual(['小红', '苹果']);
  });

  it.each([
    '1. 你的名字是什么？\n雪绒\n\n3. 你最擅长什么魔法？\n消解',
    '1. 你的名字是什么\n答：雪绒\n３、你最擅长什么魔法\n答案：消解',
    '## **Q1：你的名字是什么？**\n\n**答：** 雪绒\n\n- **Q3：你最擅长什么魔法？**\n**答：消解**',
    'Q1：你的名字是什么？ A：雪绒\nQ3：你最擅长什么魔法？A：消解',
    'Q1：你的名字是什么？ A：雪绒\nQ3：你最擅长什么魔法？\nA：消解',
  ])('从带题文本提取答案并保留题号 (%s)', (input) => {
    const result = parseBulkQuestionnaireAnswers(input, { targets });
    expect(result.format).toBe('qa');
    expect(result.entries.map(({ index, value }) => [index, value])).toEqual([[0, '雪绒'], [2, '消解']]);
  });

  it('用当前问卷正文识别没有问号和答标记的编号题目', () => {
    const result = parseBulkQuestionnaireAnswers('一、名字\n雪绒\n三、魔法\n消解', {
      targets: [{ ...targets[0]!, question: '名字' }, { ...targets[2]!, question: '魔法' }],
    });
    expect(result.entries.map(({ index, question, value }) => [index, question, value])).toEqual([
      [0, '名字', '雪绒'], [2, '魔法', '消解'],
    ]);
  });

  it('保留跳号、空题和多行答案中的内容', () => {
    expect(parseBulkQuestionnaireAnswers('1. 雪绒\n\n3. 消解\n补充说明\n4.').entries).toEqual([
      { index: 0, value: '雪绒' }, { index: 2, value: '消解\n补充说明' }, { index: 3, value: '' },
    ]);
    const result = parseBulkQuestionnaireAnswers('Q1: 姓名\nA: 雪绒\nA: 是对话台词\n1. 真的吗？\nQ2: 魔法\nA: 消解');
    expect(result.entries.map(({ value }) => value)).toEqual(['雪绒\nA: 是对话台词\n1. 真的吗？', '消解']);
  });

  it('按整份数字键判断编号，在两种落位都可行时请求选择', () => {
    expect(parseBulkQuestionnaireAnswers('{"1":"甲","2":"乙"}', { expectedCount: 2 }).entries).toEqual([
      { index: 0, value: '甲' }, { index: 1, value: '乙' },
    ]);
    const sparse = '{"1":"甲","2":"乙"}';
    expect(parseBulkQuestionnaireAnswers(sparse, { expectedCount: 3 })).toMatchObject({ entries: [], numberingChoices: [1, 0] });
    expect(parseBulkQuestionnaireAnswers(sparse, { expectedCount: 3, numberingBase: 0 }).entries[0]?.index).toBe(1);
    expect(parseBulkQuestionnaireAnswers(sparse, { expectedCount: 3, numberingBase: 1 }).entries[0]?.index).toBe(0);
    expect(parseBulkQuestionnaireAnswers('{"0":"甲","2":"丙"}', { expectedCount: 3 }).entries[1]?.index).toBe(2);
  });

  it('识别 JSON 围栏和无效 JSON，拒绝同名键静默覆盖', () => {
    const fenced = ['```json', '{"1":"雪绒"}', '```'].join('\n');
    expect(parseBulkQuestionnaireAnswers(fenced, { expectedCount: 1 }).entries).toEqual([{ index: 0, value: '雪绒' }]);
    expect(parseBulkQuestionnaireAnswers('{"answers":["雪绒",]}')).toMatchObject({ entries: [], warnings: ['invalid-json'] });
    expect(parseBulkQuestionnaireAnswers('{"answersByKey":{"a":"甲","\\u0061":"乙"}}'))
      .toMatchObject({ entries: [], warnings: ['duplicate-json-keys'] });
    expect(parseBulkQuestionnaireAnswers('Q1：你的名字是什么？')).toMatchObject({ format: 'qa', warnings: ['incomplete-qa'] });
  });
});

describe('批量答案匹配', () => {
  const visible = [targets[0]!, targets[2]!];
  const lookup = buildQuestionnaireAnswerLookup(targets);

  it('显式 Key 和题目 ID 使用全集，纯位置使用当前可见序', () => {
    const raw = '{"answersByKey":{"alpha::two":"隐藏题的答案","beta::one":"可见题的答案"}}';
    const byKey = matchBulkQuestionnaireAnswers(parseBulkQuestionnaireAnswers(raw).entries, lookup, visible);
    expect(byKey.matches.map(({ target, hidden }) => [target.key, hidden])).toEqual([
      ['alpha::two', true], ['beta::one', false],
    ]);
    const byId = matchBulkQuestionnaireAnswers(parseBulkQuestionnaireAnswers('{"two":"按 ID"}').entries, lookup, visible);
    expect(byId.matches[0]?.target.key).toBe('alpha::two');
    const byIndex = matchBulkQuestionnaireAnswers(parseBulkQuestionnaireAnswers('甲\n乙').entries, lookup, visible);
    expect(byIndex.matches.map(({ target }) => target.key)).toEqual(['alpha::one', 'beta::one']);
  });

  it('无作用域的重复 ID、明确指定其他问卷、同一题的冲突均不误写', () => {
    const parsed = parseBulkQuestionnaireAnswers(JSON.stringify({ answerEntries: [
      { questionId: 'one', answer: '重名 ID' },
      { questionId: 'two', questionnaireId: 'old-form', answer: '旧问卷' },
      { key: 'alpha::one', answer: '第一次' },
      { question: targets[0]?.question, answer: '第二次' },
      { key: 'beta::one', answer: '唯一对应' },
    ] }));
    const result = matchBulkQuestionnaireAnswers(parsed.entries, lookup, visible);
    expect(result.unmatchedEntries).toHaveLength(2);
    expect(result.duplicateTargets.map(({ key }) => key)).toEqual(['alpha::one']);
    expect(result.matches.map(({ value }) => value)).toEqual(['唯一对应']);
    const repeated = buildQuestionnaireAnswerLookup([...targets, { ...targets[0]!, key: 'second-alpha::one' }]);
    expect(matchBulkQuestionnaireAnswers([{ index: 0, value: '甲', questionnaireId: 'alpha', questionId: 'one' }], repeated)
      .unmatchedEntries).toHaveLength(1);
  });
});
