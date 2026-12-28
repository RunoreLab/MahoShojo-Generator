import { extractTitleFromBattleMarkdown, splitStreamMeta, type ArenaBattleReport } from '@mahoshojo/ai-core/arena-generation';
import { looksLikeTrivialEmptyOutput } from '@mahoshojo/ai-core/stream-events';
import { SafeJsonValueSchema } from '@mahoshojo/contracts/json-value';
import { buildSafeFileName } from '@mahoshojo/ui-web/client';
import { MobileError } from '../../platform/bridge';
import { generateDirect, type DirectProfile } from '../../platform/direct';
import { download, MAX_FILE_BYTES } from '../../platform/files';
import { battleMessages, reporterInfo, type BattleDraft } from './input';

export type BattleReport = ArenaBattleReport & {
  reportFormat: 'markdown';
  completion: 'completed' | 'partial' | 'imported';
  participants: string[];
};

function reportFromText(text: string, participants: string[], completion: BattleReport['completion']): BattleReport {
  return {
    completion, participants, reportFormat: 'markdown',
    headline: extractTitleFromBattleMarkdown(text), reporterInfo,
    article: { body: text, analysis: '' }, officialReport: { winner: '', conclusion: '' },
  };
}

export async function requestBattle(
  draft: BattleDraft, profile: DirectProfile, signal: AbortSignal, onProgress: (tail: string) => void,
  onWait?: (notice: string) => void,
): Promise<{ report?: BattleReport; message?: string }> {
  const messages = battleMessages(draft);
  let received = '';
  const participants = draft.roster.map(entry => entry.name);
  try {
    signal.throwIfAborted();
    const text = await generateDirect(messages, signal, chunk => {
      if (signal.aborted) return;
      received += chunk;
      onProgress(received.slice(-4000));
    }, profile, { onWait });
    signal.throwIfAborted();
    const body = splitStreamMeta(text).markdown;
    if (looksLikeTrivialEmptyOutput(body)) return { message: '未收到有效战报正文，本次没有生成可用的战报。' };
    return { report: reportFromText(body, participants, 'completed') };
  } catch (cause) {
    const cancelled = cause instanceof DOMException && cause.name === 'AbortError';
    const message = cancelled
      ? '已取消或停止生成。已发出的请求仍可能计费。'
      : cause instanceof MobileError ? cause.message : '未能确认生成结果，请先到设置查看最近一次请求。';
    const partial = splitStreamMeta(received).markdown;
    if (!partial.trim()) return { message };
    return { message, report: reportFromText(partial, participants, 'partial') };
  }
}

export async function readReportFile(file: File): Promise<BattleReport> {
  if (file.size > MAX_FILE_BYTES) throw new Error('战报文件不能超过 8 MiB。');
  if (!/\.(json|md|txt)$/i.test(file.name)) throw new Error('请选择 JSON、Markdown 或文本战报。');
  const content = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
  if (!content.trim()) throw new Error('战报正文为空。');
  if (!/\.json$/i.test(file.name)) return reportFromText(content, [], 'imported');
  let value: unknown;
  try { value = JSON.parse(content); }
  catch { throw new Error('无法读取战报 JSON。'); }
  const safe = SafeJsonValueSchema.safeParse(value);
  if (!safe.success || !safe.data || typeof safe.data !== 'object' || Array.isArray(safe.data)) throw new Error('战报结构无效。');
  const { article, reportFormat, participants, completion } = safe.data;
  if ((reportFormat && reportFormat !== 'markdown') || !article || typeof article !== 'object' || Array.isArray(article)
    || typeof article.body !== 'string' || !article.body.trim()) throw new Error('请打开包含正文的普通文本战报。');
  const names = Array.isArray(participants) ? participants.filter((item): item is string => typeof item === 'string') : [];
  // 重建阅读视图，不接入原件中的 HTML、脚本、站外资源、排名、作者身份或卡片更新。
  return reportFromText(article.body, names, completion === 'partial' ? 'partial' : 'imported');
}

export function downloadReport(report: BattleReport, format: 'txt' | 'json') {
  const basename = (report.completion === 'partial' ? '未完成战报_' : '战报_') + report.headline;
  const text = format === 'txt' ? report.article.body : JSON.stringify(report, null, 2);
  if (new TextEncoder().encode(text).byteLength > MAX_FILE_BYTES) throw new Error('文件超过 8 MiB，请尝试导出纯文本。');
  return download(buildSafeFileName(basename, format), text, format === 'txt' ? 'text/plain' : 'application/json');
}
