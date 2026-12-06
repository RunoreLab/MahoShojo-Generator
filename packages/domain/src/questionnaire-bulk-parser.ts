import {
  normalizeQuestionnaireMatchText,
  resolveQuestionnaireAnswerTarget,
  type QuestionnaireAnswerLookup,
  type QuestionnaireAnswerMatchTarget,
} from './questionnaire';

export type BulkParseFormat = 'json' | 'qa' | 'paragraphs' | 'lines' | 'unknown';
export type BulkInputFormat = Exclude<BulkParseFormat, 'unknown'> | 'auto';
export type BulkNumberingBase = 0 | 1;

export type BulkParseEntry = {
  index: number;
  value: string;
  key?: string;
  question?: string;
  questionId?: string;
  questionnaireId?: string;
  questionnaireTitle?: string;
};

export type BulkParseOptions = {
  expectedCount?: number;
  orderedQuestionIds?: string[];
  orderedQuestionKeys?: string[];
  targets?: readonly QuestionnaireAnswerMatchTarget[];
  format?: BulkInputFormat;
  numberingBase?: BulkNumberingBase;
};

export type BulkParseResult = {
  entries: BulkParseEntry[];
  format: BulkParseFormat;
  warnings: string[];
  numberingChoices?: readonly BulkNumberingBase[];
};

const parsedResult = (format: BulkParseFormat, entries: BulkParseEntry[], ...warnings: string[]): BulkParseResult =>
  ({ format, entries, warnings });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const coerceToString = (value: unknown): string => {
  if (value === null || value === undefined) return '';
  return typeof value === 'string' ? value : JSON.stringify(value) ?? '';
};

const readJsonEntry = (value: unknown, index: number): BulkParseEntry => {
  if (!isRecord(value)) return { index, value: coerceToString(value).trim() };
  return {
    index,
    value: coerceToString(value.answer ?? value.value),
    key: typeof value.key === 'string' ? value.key : undefined,
    question: typeof value.question === 'string' ? value.question : undefined,
    questionId: typeof value.questionId === 'string' ? value.questionId : undefined,
    questionnaireId: typeof value.questionnaireId === 'string' ? value.questionnaireId : undefined,
    questionnaireTitle: typeof value.questionnaireTitle === 'string' ? value.questionnaireTitle : undefined,
  };
};

// JSON.parse accepts duplicate member names and retains only the last value.
// Scan the already validated JSON so duplicate keys cannot silently replace an answer.
const hasDuplicateJsonKeys = (raw: string): boolean => {
  const scopes: (Set<string> | null)[] = [];
  let quoted: string | undefined;
  for (const [token] of raw.matchAll(/"(?:[^"\\]|\\.)*"|[{}\[\]:,]/gs)) {
    switch (token) {
      case '{': scopes.push(new Set()); break;
      case '[': scopes.push(null); break;
      case '}':
      case ']': scopes.pop(); break;
      case ':': {
        const object = scopes.at(-1);
        if (object && quoted !== undefined) {
          const key = JSON.parse(quoted) as string;
          if (object.has(key)) return true;
          object.add(key);
        }
        break;
      }
    }
    quoted = token.startsWith('"') ? token : undefined;
  }
  return false;
};

const parseFromJson = (raw: string, options: BulkParseOptions): BulkParseResult => {
  let input: unknown;
  try {
    input = JSON.parse(raw) as unknown;
  } catch {
    return parsedResult('json', [], 'invalid-json');
  }
  if (hasDuplicateJsonKeys(raw)) return parsedResult('json', [], 'duplicate-json-keys');
  if (Array.isArray(input)) return parsedResult('json', input.map(readJsonEntry));
  if (!isRecord(input)) return parsedResult('json', [], 'unsupported-json');

  const array = input.answerEntries ?? input.userAnswers ?? input.answers ?? input.answerItems;
  if (Array.isArray(array)) return parsedResult('json', array.map(readJsonEntry));

  if (isRecord(input.answersByKey)) {
    return parsedResult('json', Object.entries(input.answersByKey).map(([key, value], index) =>
      ({ key, index, value: coerceToString(value) })));
  }

  const orderedIds = options.orderedQuestionIds ?? [];
  const knownKeys = new Set(options.targets?.map(({ key }) => key) ?? options.orderedQuestionKeys);
  const entries: BulkParseEntry[] = [];
  const numbered: BulkParseEntry[] = [];
  for (const [key, value] of Object.entries(input)) {
    const answer = coerceToString(value);
    if (/^\d+$/.test(key) && Number.isSafeInteger(Number(key))) {
      numbered.push({ index: Number(key), value: answer });
    } else if (knownKeys.has(key) || key.includes('::')) {
      entries.push({ index: entries.length, key, value: answer });
    } else {
      const position = orderedIds.indexOf(key);
      entries.push({ index: position === -1 ? entries.length : position, questionId: key, value: answer });
    }
  }
  if (numbered.length === 0) return parsedResult('json', entries);

  const count = options.expectedCount ?? options.targets?.length ?? options.orderedQuestionKeys?.length ?? orderedIds.length;
  const hasZero = numbered.some(({ index }) => index === 0);
  const canBeZeroBased = count > 0 && numbered.every(({ index }) => index < count);
  if (!hasZero && canBeZeroBased && options.numberingBase === undefined) {
    return { ...parsedResult('json', entries), numberingChoices: [1, 0] };
  }
  const base = hasZero ? 0 : options.numberingBase ?? 1;
  return parsedResult('json', [...entries, ...numbered.map((entry) => ({ ...entry, index: entry.index - base }))]);
};

const NUMERAL = String.raw`[0-9０-９]+|[〇零一二两三四五六七八九十百]+`;
const NUMBERED_LINE = new RegExp(String.raw`^(?:[（(【]\s*)?(${NUMERAL})\s*[.．)）、】:：-](?![0-9０-９])\s*(.*)$`, 'u');
const QUESTION_LINE = new RegExp(
  String.raw`^(?:Q(?:uestion)?|问题|问|第)\s*(${NUMERAL})?\s*(?:题\s*)?(?:[（(【\[]\s*([^）)】\]]*)\s*[）)】\]]\s*)?(?:\*\*|__)?[:：](.*)$`,
  'iu',
);
const ANSWER_MARKER = String.raw`(\*\*|__)?(?:Answer|回答|答案|答|A)\s*(${NUMERAL})?\s*(?:\*\*|__)?[:：]`;
const ANSWER_LINE = new RegExp(String.raw`^${ANSWER_MARKER}(.*)$`, 'iu');
const INLINE_ANSWER = new RegExp(String.raw`(?:\s+|(?<=[?？]))${ANSWER_MARKER}(.*)$`, 'iu');
const CHINESE_DIGITS: Readonly<Record<string, number>> = {
  〇: 0, 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};

const readQuestionIndex = (number: string | undefined): number | undefined => {
  if (!number) return undefined;
  const normalized = number.normalize('NFKC');
  let value = Number(normalized);
  if (Number.isNaN(value)) {
    if (!/^(?:[一二两三四五六七八九]百[零〇]?)?(?:[一二两三四五六七八九]?十)?[一二两三四五六七八九]?$/.test(normalized)) {
      return undefined;
    }
    value = 0;
    let digit: number | undefined;
    for (const character of normalized) {
      if (character === '十' || character === '百') {
        value += (digit ?? 1) * (character === '十' ? 10 : 100);
        digit = undefined;
      } else {
        digit = CHINESE_DIGITS[character];
      }
    }
    value += digit ?? 0;
  }
  return Number.isSafeInteger(value) && value > 0 ? value - 1 : undefined;
};

const stripMarkdownPrefix = (raw: string): string =>
  raw.trim().replace(/^(?:>\s*)+/, '').replace(/^#{1,6}\s+/, '').replace(/^[-+*•]\s+/, '');

const unwrapEmphasis = (text: string): string => text.trim().replace(/^(\*\*|__)(.*?)\1$/u, '$2').trim();

const readNumberedLine = (raw: string): { index: number; text: string } | undefined => {
  const match = unwrapEmphasis(stripMarkdownPrefix(raw)).match(NUMBERED_LINE);
  const index = readQuestionIndex(match?.[1]);
  if (!match || index === undefined) return undefined;
  return { index, text: match[2]!.trim() };
};

const readMarkedAnswer = (match: RegExpMatchArray): string => {
  const [wrapper, , content = ''] = match.slice(1);
  let value = content.trim();
  if (wrapper && value.startsWith(wrapper)) value = value.slice(wrapper.length);
  else if (wrapper && value.endsWith(wrapper)) value = value.slice(0, -wrapper.length);
  return value.trim();
};

type QuestionHeader = {
  index?: number;
  question?: string;
  questionnaireTitle?: string;
  answer?: string;
};

const readQuestionHeader = (
  raw: string,
  knownQuestions: ReadonlySet<string>,
  nextLine: string,
  insideMarkedAnswer: boolean,
): QuestionHeader | null => {
  const line = stripMarkdownPrefix(raw);
  const explicit = line.replace(/^(\*\*|__)/, '').match(QUESTION_LINE);
  const numbered = explicit ? undefined : readNumberedLine(raw);
  if (!explicit && !numbered) return null;

  const text = (explicit?.[3] ?? numbered?.text ?? '').trim();
  const inline = text.match(INLINE_ANSWER);
  const prompt = (inline ? text.slice(0, inline.index) : text).trim();
  // Question-only Markdown may close just after the colon or at the end of the prompt.
  const question = unwrapEmphasis(prompt).replace(/^(\*\*|__)|(\*\*|__)$/g, '').trim();
  const known = knownQuestions.has(normalizeQuestionnaireMatchText(question));
  const nextIsMarked = ANSWER_LINE.test(stripMarkdownPrefix(nextLine));
  if (!explicit && !known && !inline && !nextIsMarked && (insideMarkedAnswer || !/[?？]$/.test(question))) {
    return null;
  }
  return {
    index: explicit ? readQuestionIndex(explicit[1]) : numbered?.index,
    question: question || undefined,
    questionnaireTitle: explicit?.[2]?.trim() || undefined,
    answer: inline ? readMarkedAnswer(inline) : undefined,
  };
};

const parseFromQaText = (raw: string, targets: BulkParseOptions['targets']): BulkParseResult | null => {
  const knownQuestions = new Set(targets?.map(({ question }) => normalizeQuestionnaireMatchText(question)));
  const lines = raw.split('\n');
  const entries: BulkParseEntry[] = [];
  let current: QuestionHeader | null = null;
  let body: string[] = [];
  let sawAnswerMarker = false;
  let incomplete = false;
  let fence: string | undefined;

  const flush = () => {
    if (current === null) return;
    const { index, question, questionnaireTitle } = current;
    const value = body.join('\n').trim();
    if (!value && !sawAnswerMarker) incomplete = true;
    entries.push({ index: index ?? entries.length, question, questionnaireTitle, value });
  };

  for (const [index, line] of lines.entries()) {
    const fenceLine = line.trim().match(/^(\x60{3,}|~{3,})/u)?.[1];
    if (fence || fenceLine) {
      if (current !== null) body.push(line);
      if (!fence) fence = fenceLine;
      else if (fenceLine?.startsWith(fence)) fence = undefined;
      continue;
    }
    let following = index + 1;
    if (line.trim()) {
      while (following < lines.length && !lines[following]!.trim()) following += 1;
    }
    const heading = readQuestionHeader(line, knownQuestions, lines[following] ?? '', sawAnswerMarker);
    if (heading) {
      flush();
      current = heading;
      body = heading.answer === undefined ? [] : [heading.answer];
      sawAnswerMarker = heading.answer !== undefined;
      continue;
    }
    if (current === null) continue;
    const answer = ANSWER_LINE.exec(stripMarkdownPrefix(line));
    if (answer && !sawAnswerMarker && !body.some((part) => part.trim())) {
      body = [readMarkedAnswer(answer)];
      sawAnswerMarker = true;
    } else {
      body.push(line);
    }
  }
  flush();
  if (entries.length === 0) return null;
  return incomplete ? parsedResult('qa', entries, 'incomplete-qa') : parsedResult('qa', entries);
};

const parseAnswerBlocks = (
  raw: string,
  format: 'lines' | 'qa',
  readHeader: (line: string) => { index?: number; text: string } | undefined,
): BulkParseResult | null => {
  const lines = raw.split('\n');
  if (!readHeader(lines[0] ?? '')) return null;
  const entries: BulkParseEntry[] = [];
  for (const line of lines) {
    const answer = readHeader(line);
    if (answer) {
      entries.push({ index: answer.index ?? entries.length, value: answer.text });
    } else {
      const previous = entries.at(-1);
      if (previous) previous.value += '\n' + line;
    }
  }
  return parsedResult(format, entries.map((entry) => ({ ...entry, value: entry.value.trim() })));
};

const parseLines = (raw: string): BulkParseResult => {
  const entries: BulkParseEntry[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    const answer = ANSWER_LINE.exec(stripMarkdownPrefix(line));
    const numbered = readNumberedLine(line);
    entries.push({
      index: numbered?.index ?? readQuestionIndex(answer?.[2]) ?? entries.length,
      value: numbered?.text ?? (answer ? readMarkedAnswer(answer) : line.trim().replace(/^[-*•]+\s+/, '')),
    });
  }
  return parsedResult('lines', entries);
};

export const parseBulkQuestionnaireAnswers = (rawInput: string, options: BulkParseOptions = {}): BulkParseResult => {
  const trimmed = (rawInput ?? '').replace(/\r\n?/g, '\n').trim();
  if (!trimmed) return parsedResult('unknown', [], 'empty');
  const fenced = /^\x60{3}(json|markdown|md|text|txt)?[ \t]*\n([\s\S]*?)\n\x60{3}$/iu.exec(trimmed);
  const raw = fenced?.[2]?.trim() ?? trimmed;
  const format = options.format ?? 'auto';
  const looksLikeJson = fenced?.[1]?.toLowerCase() === 'json' || /^(?:\{|\[\s*(?:[\]"{[\d-]|true\b|false\b|null\b|$))/u.test(raw);
  if (format === 'json' || (format === 'auto' && looksLikeJson)) return parseFromJson(raw, options);

  if (format === 'auto' || format === 'qa') {
    const qa = parseFromQaText(raw, options.targets);
    if (qa) return qa;
    const marked = parseAnswerBlocks(raw, 'qa', (line) => {
      const answer = ANSWER_LINE.exec(stripMarkdownPrefix(line));
      return answer ? { index: readQuestionIndex(answer[2]), text: readMarkedAnswer(answer) } : undefined;
    });
    if (marked) return marked;
    if (format === 'qa') return parsedResult('qa', [], 'unrecognized-format');
  }
  if (format === 'lines') return parseLines(raw);
  const numbered = format === 'auto' ? parseAnswerBlocks(raw, 'lines', readNumberedLine) : null;
  if (numbered) return numbered;
  const paragraphs = raw.split(/\n\s*\n+/u).map((text) => text.trim()).filter(Boolean);
  if (format === 'paragraphs' || paragraphs.length > 1) {
    return parsedResult('paragraphs', paragraphs.map((value, index) => ({ index, value })));
  }
  return parseLines(raw);
};

export type BulkAnswerMatch<T extends QuestionnaireAnswerMatchTarget> = {
  target: T;
  value: string;
  hidden: boolean;
};

export const matchBulkQuestionnaireAnswers = <T extends QuestionnaireAnswerMatchTarget>(
  entries: readonly BulkParseEntry[],
  lookup: QuestionnaireAnswerLookup<T>,
  visibleTargets: readonly T[] = lookup.ordered,
) => {
  const visibleKeys = new Set(visibleTargets.map(({ key }) => key));
  const matches = new Map<string, BulkAnswerMatch<T>>();
  const duplicateTargets = new Map<string, T>();
  const unmatchedEntries: BulkParseEntry[] = [];
  let emptyCount = 0;

  for (const entry of entries) {
    if (!entry.value.trim()) {
      emptyCount += 1;
      continue;
    }
    const questionnaireId = entry.questionnaireId?.trim();
    const questionId = entry.questionId?.trim();
    const keyMatches = entry.key && lookup.byKey.has(entry.key.trim());
    const repeatedForm = !keyMatches && questionnaireId && questionId
      && (lookup.byQuestionId.get(questionId)?.filter((item) => item.questionnaireId === questionnaireId).length ?? 0) > 1;
    const hasIdentity = Boolean(entry.key || entry.questionId);
    const hasMetadata = hasIdentity || Boolean(entry.question || entry.questionnaireId || entry.questionnaireTitle);
    const input = entry.key || (questionnaireId && questionId) ? { ...entry, question: undefined } : entry;
    const target = !hasMetadata ? visibleTargets[entry.index]
      : repeatedForm ? null : resolveQuestionnaireAnswerTarget(lookup, input);
    if (!target
      || (questionnaireId && questionnaireId !== target.questionnaireId)
      || (questionId && questionId !== target.questionId)
      || (!hasIdentity && entry.questionnaireTitle
        && normalizeQuestionnaireMatchText(entry.questionnaireTitle) !== normalizeQuestionnaireMatchText(target.questionnaireTitle))) {
      unmatchedEntries.push(entry);
      continue;
    }
    if (matches.has(target.key) || duplicateTargets.has(target.key)) {
      matches.delete(target.key);
      duplicateTargets.set(target.key, target);
      continue;
    }
    matches.set(target.key, { target, value: entry.value, hidden: !visibleKeys.has(target.key) });
  }
  return { matches: [...matches.values()], unmatchedEntries, duplicateTargets: [...duplicateTargets.values()], emptyCount };
};
