import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, ClipboardPaste } from 'lucide-react';
import {
  buildQuestionnaireAnswerLookup,
  type QuestionnaireAnswerLookup,
  type QuestionnaireAnswerMatchTarget,
} from '@mahoshojo/domain/questionnaire';
import {
  matchBulkQuestionnaireAnswers,
  parseBulkQuestionnaireAnswers,
  type BulkInputFormat,
  type BulkNumberingBase,
  type BulkParseFormat,
  type BulkParseResult,
} from '@mahoshojo/domain/questionnaire-bulk-parser';
import {
  applyQuestionnaireAnswerImportEntries,
  extractQuestionnaireAnswersFromCharacterCard,
  type QuestionnaireAnswerMergeMode,
} from '@mahoshojo/domain/questionnaire-answer-import';
import { Button } from '../card-library/Button';

export type BulkAnswerToolsVariant = 'light' | 'dark' | 'contrast' | 'app';

export interface BulkAnswerToolsProps<T extends QuestionnaireAnswerMatchTarget = QuestionnaireAnswerMatchTarget> {
  /** 全部题目的匹配目标，含 displayIf/jump 隐藏的题。 */
  targets: T[];
  /**
   * 无元数据条目的序号回落目标——可见流序（求值后的 mergedQuestions）。
   * 与 Web `/details` handleBulkFill 同口径；缺省回退到 `targets`。
   */
  indexFallbackTargets?: T[];
  answersByKey: Record<string, string>;
  /** 填充/导入成功后回传新的按键回答集，页面负责同步当前题输入框。 */
  onApplyAnswers: (next: Record<string, string>) => void;
  /** 成功/统计提示（Web 用 alert；Desktop 用页面状态文案）。 */
  onInfo?: (message: string) => void;
  onError?: (message: string) => void;
  /** 可选的「清空存档」按钮：存档语义各端不同，由页面注入。 */
  onClearDraft?: () => void;
  /** 受控折叠（Web 把 UI 折叠态写进草稿）；缺省为非受控内部状态。 */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  disabled?: boolean;
  disabledReason?: string;
  variant?: BulkAnswerToolsVariant;
}

type ThemeClasses = {
  container: string;
  toggle: string;
  textarea: string;
  clearButton: string;
  importBox: string;
  importTitle: string;
  importHint: string;
  mergeSelect: string;
  fileLabel: string;
};

const THEMES: Record<BulkAnswerToolsVariant, ThemeClasses> = {
  light: {
    container: 'my-4 bg-gray-100 rounded-lg p-3',
    toggle: 'flex items-center justify-between w-full text-left font-medium text-gray-700 hover:text-blue-600',
    textarea: 'input-field h-20',
    clearButton: 'text-sm text-red-600 hover:underline',
    importBox: 'mt-4 rounded-lg border border-blue-100 bg-white p-3',
    importTitle: 'text-sm font-medium text-gray-700',
    importHint: 'mt-1 text-xs text-gray-500',
    mergeSelect: 'rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs text-gray-700',
    fileLabel: 'mt-3 inline-flex cursor-pointer items-center rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm font-medium text-blue-700 hover:border-blue-300 hover:bg-blue-100',
  },
  dark: {
    container: 'my-4 rounded-lg border border-slate-700 bg-slate-900/60 p-3',
    toggle: 'flex items-center justify-between w-full text-left font-medium text-slate-200 hover:text-emerald-300',
    textarea: 'h-20 w-full rounded-lg border border-slate-700 bg-slate-950/40 px-3 py-2 text-sm text-slate-100',
    clearButton: 'text-sm text-rose-300 hover:underline',
    importBox: 'mt-4 rounded-lg border border-slate-700 bg-slate-950/40 p-3',
    importTitle: 'text-sm font-medium text-slate-200',
    importHint: 'mt-1 text-xs text-slate-400',
    mergeSelect: 'rounded-lg border border-slate-600 bg-slate-950/40 px-3 py-2 text-xs text-slate-200',
    fileLabel: 'mt-3 inline-flex cursor-pointer items-center rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-sm font-medium text-emerald-200 hover:border-emerald-300 hover:bg-emerald-500/20',
  },
  /** Web `/canshou` 现行观感：浅色折叠外壳套深色导入盒。 */
  contrast: {
    container: 'my-4 bg-gray-100 rounded-lg p-3',
    toggle: 'flex items-center justify-between w-full text-left font-medium text-gray-700 hover:text-blue-600',
    textarea: 'input-field h-20',
    clearButton: 'text-sm text-red-600 hover:underline',
    importBox: 'mt-4 rounded-lg border border-slate-700 bg-slate-950/40 p-3',
    importTitle: 'text-sm font-medium text-slate-100',
    importHint: 'mt-1 text-xs text-slate-400',
    mergeSelect: 'rounded-lg border border-slate-600 bg-slate-900 px-3 py-2 text-xs text-slate-100',
    fileLabel: 'mt-3 inline-flex cursor-pointer items-center rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-sm font-medium text-emerald-200 hover:border-emerald-300 hover:bg-emerald-500/20',
  },
  app: {
    container: 'my-4 rounded-lg border border-(--app-border) bg-(--app-surface) p-3',
    toggle: 'flex items-center justify-between w-full text-left font-medium text-(--app-text) hover:opacity-80',
    textarea: 'h-20 w-full rounded border border-(--app-border) bg-(--app-surface) px-3 py-2 text-sm text-(--app-text)',
    clearButton: 'text-sm text-red-500 hover:underline',
    importBox: 'mt-4 rounded-lg border border-(--app-border) p-3',
    importTitle: 'text-sm font-medium text-(--app-text)',
    importHint: 'mt-1 text-xs text-(--app-text-muted)',
    mergeSelect: 'rounded-lg border border-(--app-border) bg-(--app-surface) px-3 py-2 text-xs text-(--app-text)',
    fileLabel: 'mt-3 inline-flex cursor-pointer items-center rounded-lg border border-(--app-border) px-3 py-2 text-sm font-medium text-(--app-text) hover:opacity-80',
  },
};

const FORMAT_LABELS: Record<BulkParseFormat, string> = {
  qa: 'Q/A',
  json: 'JSON',
  paragraphs: '段落',
  lines: '逐行',
  unknown: '未知',
};

const INPUT_FORMAT_LABELS: Record<BulkInputFormat, string> = {
  auto: '自动识别',
  qa: '带题问答',
  lines: '逐行答案',
  paragraphs: '每段一题',
  json: 'JSON',
};

const PARSE_MESSAGES: Record<string, string> = {
  empty: '请先粘贴答案。',
  'invalid-json': 'JSON 格式有误，请检查括号、引号和逗号。',
  'duplicate-json-keys': 'JSON 中有重复的键，请确认各题保留哪条答案。',
  'unsupported-json': '请选择包含答案数组或按题号、题目 ID 编排的 JSON。',
  'incomplete-qa': '有题目缺少答案，核对后可只填写已匹配的内容。',
  'unrecognized-format': '当前格式未识别到答案，请检查文本或切换输入格式。',
};

type PasteReview<T extends QuestionnaireAnswerMatchTarget> = ReturnType<typeof matchBulkQuestionnaireAnswers<T>> & {
  parsed: BulkParseResult;
  choices?: readonly BulkNumberingBase[];
  base?: BulkNumberingBase;
  inputFormat: BulkInputFormat;
  mergeMode: QuestionnaireAnswerMergeMode;
  answers: Record<string, string>;
  lookup: QuestionnaireAnswerLookup<T>;
  visible: readonly T[];
};

const hasSavedAnswer = (value: string | undefined) => typeof value === 'string' && Boolean(value.trim());

const describeTarget = (target: QuestionnaireAnswerMatchTarget) =>
  target.questionnaireTitle ? target.questionnaireTitle + ' · ' + target.question : target.question;

function PasteReviewPanel<T extends QuestionnaireAnswerMatchTarget>({
  review,
  disabled,
  onChooseBase,
  onConfirm,
  onCancel,
}: {
  review: PasteReview<T>;
  disabled: boolean;
  onChooseBase: (base: BulkNumberingBase | undefined) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const baseId = useId();
  const { mergeMode } = review;
  const canApply = !review.parsed.numberingChoices && review.matches.some(({ target, value }) =>
    value !== review.answers[target.key] && (mergeMode === 'overwrite' || !hasSavedAnswer(review.answers[target.key])));
  return (
    <div className="space-y-3 rounded-lg border border-(--app-border) bg-(--app-surface) p-3 text-sm text-(--app-text)">
      <p className="font-medium" role="status">核对填充内容</p>
      {review.choices && (
        <div className="input-group">
          <label className="input-label" htmlFor={baseId}>数字键 JSON 编号起点</label>
          <select
            id={baseId}
            className="input-field"
            disabled={disabled}
            value={review.base ?? ''}
            onChange={(event) => onChooseBase(event.target.value === '' ? undefined : Number(event.target.value) as BulkNumberingBase)}
          >
            <option value="">选择后查看对应的题目</option>
            <option value={1}>从 1 起算</option>
            <option value={0}>从 0 起算</option>
          </select>
        </div>
      )}
      {review.parsed.warnings.map((code) => <p key={code}>{PARSE_MESSAGES[code]}</p>)}
      {review.unmatchedEntries.length > 0 && (
        <p>未匹配 {review.unmatchedEntries.length} 条：{review.unmatchedEntries.map((entry) =>
          entry.question || entry.key || entry.questionId || '第 ' + (entry.index + 1) + ' 项').join('、')}。</p>
      )}
      {review.duplicateTargets.length > 0 && (
        <p>同一题有多条答案，已跳过：{review.duplicateTargets.map(describeTarget).join('、')}。</p>
      )}
      {review.matches.length > 0 && (
        <ul className="max-h-56 space-y-2 overflow-y-auto" aria-label="预览题目和答案">
          {review.matches.map(({ target, value, hidden }) => {
            const previous = review.answers[target.key];
            const action = previous === value ? '答案相同'
              : hasSavedAnswer(previous) ? (mergeMode === 'overwrite' ? '覆盖已有答案' : '保留已有答案') : null;
            return (
              <li key={target.key} className="border-t border-(--app-border) pt-2">
                <p className="break-words font-medium">{describeTarget(target)}</p>
                {(hidden || action) && (
                  <p className="text-(--app-text-muted)">{[hidden && '当前隐藏', action].filter(Boolean).join(' · ')}</p>
                )}
                <p className="whitespace-pre-wrap break-words">{value}</p>
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        <Button variant="neutral" size="sm" disabled={disabled || !canApply} onClick={onConfirm}>确认填充</Button>
        <Button size="sm" onClick={onCancel}>返回编辑</Button>
      </div>
    </div>
  );
}

/**
 * 「一键填充答案」+「角色卡 JSON 导入」共享区段。
 *
 * 两端共用解析、对位和反馈。宿主接管草稿持久化、当前题输入和消息展示。
 */
export function BulkAnswerTools<T extends QuestionnaireAnswerMatchTarget>({
  targets,
  indexFallbackTargets,
  answersByKey,
  onApplyAnswers,
  onInfo,
  onError,
  onClearDraft,
  open: openProp,
  onOpenChange,
  disabled = false,
  disabledReason,
  variant = 'light',
}: BulkAnswerToolsProps<T>) {
  const classes = THEMES[variant];
  const [innerOpen, setInnerOpen] = useState(false);
  const open = openProp ?? innerOpen;
  const setOpen = (next: boolean) => {
    if (openProp === undefined) setInnerOpen(next);
    onOpenChange?.(next);
  };
  const [bulkAnswers, setBulkAnswers] = useState('');
  const [mergeMode, setMergeMode] = useState<QuestionnaireAnswerMergeMode>('fill-empty');
  const [pasteMergeMode, setPasteMergeMode] = useState<QuestionnaireAnswerMergeMode>('fill-empty');
  const [format, setFormat] = useState<BulkInputFormat>('auto');
  const [review, setReview] = useState<PasteReview<T> | null>(null);
  const lookup = useMemo(() => buildQuestionnaireAnswerLookup(targets), [targets]);
  const panelId = useId();
  const visible = indexFallbackTargets ?? targets;
  const reason = disabledReason ?? (visible.length === 0 ? '当前没有可填充的题目，请先选择问卷。' : undefined);
  const unavailable = disabled || Boolean(reason);
  const fileReadRevision = useRef(0);
  useEffect(() => () => { fileReadRevision.current += 1; }, [
    answersByKey, bulkAnswers, format, lookup, mergeMode, open, pasteMergeMode, unavailable, visible,
  ]);

  const readPaste = ({
    base,
    choices,
    raw = bulkAnswers,
    inputFormat = format,
    requestedMergeMode = pasteMergeMode,
  }: {
    base?: BulkNumberingBase;
    choices?: readonly BulkNumberingBase[];
    raw?: string;
    inputFormat?: BulkInputFormat;
    requestedMergeMode?: QuestionnaireAnswerMergeMode;
  } = {}): PasteReview<T> => {
    const parsed = parseBulkQuestionnaireAnswers(raw, {
      targets,
      expectedCount: visible.length,
      format: inputFormat,
      numberingBase: base,
    });
    return {
      ...matchBulkQuestionnaireAnswers(parsed.entries, lookup, visible),
      parsed,
      choices: parsed.numberingChoices ?? choices,
      base,
      inputFormat,
      mergeMode: requestedMergeMode,
      answers: answersByKey,
      lookup,
      visible,
    };
  };

  const applyPaste = (stage: PasteReview<T>) => {
    const { parsed, matches, unmatchedEntries, duplicateTargets, emptyCount } = stage;
    const updates: [string, string][] = [];
    let keptCount = 0;
    for (const { target, value } of matches) {
      const previous = stage.answers[target.key];
      if (previous === value || (stage.mergeMode === 'fill-empty' && hasSavedAnswer(previous))) {
        keptCount += 1;
        continue;
      }
      updates.push([target.key, value]);
    }
    const appliedCount = updates.length;
    if (appliedCount > 0) onApplyAnswers({ ...stage.answers, ...Object.fromEntries(updates) });
    const ignoredCount = emptyCount + unmatchedEntries.length + duplicateTargets.length;
    const summary = appliedCount > 0 ? '成功填充了 ' + appliedCount + ' 个答案' : '没有需要修改的答案';
    const details = ['识别格式 ' + FORMAT_LABELS[parsed.format]];
    if (keptCount) details.push('保留已有 ' + keptCount + ' 条');
    if (ignoredCount) details.push('跳过 ' + ignoredCount + ' 项');
    onInfo?.(summary + '（' + details.join('，') + '）。');
    if (appliedCount > 0 && !unmatchedEntries.length && !duplicateTargets.length && !parsed.warnings.length) {
      setBulkAnswers('');
    }
    setReview(null);
  };

  const handleBulkFill = () => {
    if (unavailable) return;
    const stage = readPaste();
    if (stage.parsed.numberingChoices || stage.duplicateTargets.length) {
      setReview(stage);
      return;
    }
    if (!stage.matches.length) {
      const message = PARSE_MESSAGES[stage.parsed.warnings[0] ?? ''];
      if (stage.unmatchedEntries.length) setReview(stage);
      onError?.(message ? '未识别到可填充的答案。' + message : '未识别到可填充的答案，请核对当前问卷和输入。');
      return;
    }
    if (stage.parsed.warnings.length || stage.unmatchedEntries.length
      || stage.matches.some(({ target, hidden, value }) => hidden
        || (stage.mergeMode === 'overwrite' && hasSavedAnswer(stage.answers[target.key]) && stage.answers[target.key] !== value))) {
      setReview(stage);
      return;
    }
    applyPaste(stage);
  };

  const confirmReview = () => {
    if (!review || unavailable || review.parsed.numberingChoices) return;
    const sameOrder = review.visible.length === visible.length && review.visible.every((item, index) => item.key === visible[index]?.key);
    if (review.answers !== answersByKey || review.lookup !== lookup || !sameOrder) {
      setReview(readPaste({ inputFormat: review.inputFormat, requestedMergeMode: review.mergeMode }));
      onError?.('问卷或已有答案已变化，请重新核对填充内容。');
      return;
    }
    applyPaste(review);
  };

  const handleJsonAnswerImport = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (unavailable) return;
    const revision = ++fileReadRevision.current;
    try {
      const text = await file.text();
      if (revision !== fileReadRevision.current) return;
      const parsed = JSON.parse(text) as unknown;
      if (parsed && typeof parsed === 'object' && 'answerEntries' in parsed && Array.isArray(parsed.answerEntries)) {
        const stage = readPaste({ raw: text, inputFormat: 'json', requestedMergeMode: mergeMode });
        if (!stage.matches.length && !stage.unmatchedEntries.length && !stage.duplicateTargets.length && !stage.parsed.numberingChoices) {
          onError?.(PARSE_MESSAGES[stage.parsed.warnings[0] ?? ''] ?? '备份里没有可导入的答案。');
          return;
        }
        setBulkAnswers(text);
        setReview(stage);
        return;
      }
      const extracted = extractQuestionnaireAnswersFromCharacterCard(parsed);
      if (!extracted.success) {
        onError?.(extracted.error);
        return;
      }
      const applied = applyQuestionnaireAnswerImportEntries({
        currentAnswersByKey: answersByKey,
        targets,
        lookup,
        entries: extracted.entries,
        mergeMode,
      });
      onApplyAnswers(applied.answersByKey);
      const skippedExisting = extracted.entries.length - applied.appliedCount - applied.ignoredCount;
      const modeLabel = mergeMode === 'overwrite' ? '覆盖匹配题' : '只填空题';
      onInfo?.(
        `已从${extracted.sourceLabel}导入问卷答案（${modeLabel}）：成功填充 ${applied.appliedCount} 条` +
        `${applied.overwrittenCount > 0 ? `，覆盖 ${applied.overwrittenCount} 条` : ''}` +
        `${skippedExisting > 0 ? `，保留已有 ${skippedExisting} 条` : ''}` +
        `${applied.ignoredCount > 0 ? `，忽略 ${applied.ignoredCount} 条未匹配内容` : ''}。`,
      );
    } catch (error) {
      if (revision !== fileReadRevision.current) return;
      const message = error instanceof SyntaxError
        ? 'JSON 无法解析，请检查文件内容。'
        : error instanceof Error
          ? error.message
          : '导入角色卡答案失败。';
      onError?.(message);
    }
  };

  return (
    <div className={classes.container}>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className={classes.toggle}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-describedby={reason ? panelId + '-reason' : undefined}
      >
        <span className="inline-flex items-center gap-2"><ClipboardPaste size={16} aria-hidden="true" />一键填充答案</span>
        {open ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" />}
      </button>
      {reason && <p id={panelId + '-reason'} className="mt-2 text-sm text-(--app-text-muted)">{reason}</p>}
      {open && (
        <div className="mt-3 space-y-3" id={panelId}>
          <textarea
            aria-label="粘贴问卷答案"
            value={bulkAnswers}
            onChange={(event) => {
              setBulkAnswers(event.target.value);
              setReview(null);
            }}
            placeholder="在此处粘贴所有答案：支持每行一个、Q/A 复制内容、编号列表、JSON。"
            className={classes.textarea}
            rows={4}
            disabled={unavailable}
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="input-group">
              <label className="input-label" htmlFor={panelId + '-format'}>输入格式</label>
              <select id={panelId + '-format'} value={review?.inputFormat ?? format} className="input-field" disabled={unavailable}
                onChange={(event) => { setFormat(event.target.value as BulkInputFormat); setReview(null); }}>
                {Object.entries(INPUT_FORMAT_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </div>
            <div className="input-group">
              <label className="input-label" htmlFor={panelId + '-merge'}>填充方式</label>
              <select id={panelId + '-merge'} value={review?.mergeMode ?? pasteMergeMode} className="input-field" disabled={unavailable}
                onChange={(event) => {
                  const mode = event.target.value as QuestionnaireAnswerMergeMode;
                  setPasteMergeMode(mode);
                  if (review) setReview({ ...review, mergeMode: mode });
                }}>
                <option value="fill-empty">只填空题</option>
                <option value="overwrite">覆盖匹配题</option>
              </select>
            </div>
          </div>
          {!review && <div className="flex flex-wrap items-center justify-between gap-2">
            <Button variant="neutral" size="sm" onClick={handleBulkFill} disabled={unavailable}>填充</Button>
            {onClearDraft && (
              <button type="button" onClick={onClearDraft} disabled={disabled || Boolean(disabledReason)} className={classes.clearButton}>清空存档</button>
            )}
          </div>}
          {review && <PasteReviewPanel review={review} disabled={unavailable}
            onChooseBase={(base) => setReview(readPaste({
              base, choices: review.choices, inputFormat: review.inputFormat, requestedMergeMode: review.mergeMode,
            }))}
            onConfirm={confirmReview} onCancel={() => setReview(null)} />}
          <div className={classes.importBox}>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className={classes.importTitle}>从 JSON 文件导入答案</p>
                <p className={classes.importHint}>支持问卷备份、本仓库角色卡和万途互通或往返文件。</p>
              </div>
              <select
                aria-label="导入合并方式"
                value={mergeMode}
                onChange={(event) => setMergeMode(event.target.value as QuestionnaireAnswerMergeMode)}
                className={classes.mergeSelect}
                disabled={unavailable}
              >
                <option value="fill-empty">只填空题</option>
                <option value="overwrite">覆盖匹配题</option>
              </select>
            </div>
            <label className={classes.fileLabel}>
              选择 JSON 文件
              <input
                type="file"
                accept="application/json,.json"
                className="sr-only"
                aria-label="选择 JSON 文件"
                disabled={unavailable}
                onChange={(event) => { void handleJsonAnswerImport(event); }}
              />
            </label>
          </div>
        </div>
      )}
    </div>
  );
}
