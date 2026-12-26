'use client';
import { formatStreamMetaStatus } from '@/lib/arena/stream-meta';

import { ErrorMessageBox } from '@mahoshojo/ui-web/details-controls';
import { copyTextToClipboard, downloadBlob } from '@mahoshojo/ui-web/client';
import { GenerationActionButton } from '@mahoshojo/ui-web/generation-actions';
import { Copy, Download } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  BattleStoryActions, BattleStoryBranchChainButton, BattleStoryChapterPlanControl,
  BattleStoryBranchAction,
  BattleStoryDeleteSessionControls,
  BattleStoryPendingOutcome,
  BattleStoryChapterDirectory,
  BattleStoryChapterReader,
  BattleStoryContentPreview,
  formatBattleStoryDisplayTitle,
  BattleStorySessionDirectory,
} from '@mahoshojo/ui-web/arena-story-session';

import { ProviderCooldownNotice } from '@/components/ai/ProviderCooldownNotice';
import { MarkdownBlock } from './DeferredArenaRenderers';
import { CollapsibleSection } from '@/components/shared/CollapsibleSection';
import { createWebBattleReportPorts } from '@/components/shared/battle-report-ports';
import { StreamStopButton } from '@/components/shared/StreamStopButton';
import { StreamingBattleReportCard } from './DeferredArenaRenderers';
import {
  formatBattleStoryChapterProgress,
} from '@/lib/ai-session/battle-story/plan';
import type {
  BattleStoryChapterRecord,
  BattleStoryChapterCardSnapshot,
  BattleStorySessionRecord,
} from '@/lib/ai-session/battle-story/types';
import { formatDateTime } from '@/lib/constants';
import { buildBattleStoryExportChapterMarkdown } from '@mahoshojo/domain/arena-story-export';

import { BattleStoryBranchChainModal } from './BattleStoryBranchChainModal';
import { useBattleStorySession } from '../hooks/useBattleStorySession';
import { useBattleStore } from '../stores/useBattleStore';
import {
  resolveBattleStoryChapterCardSnapshot,
  resolveBattleStoryScenarioName,
} from '../utils/battleStorySession';
import { resolveBattleReportCardManualWidthPx } from '../utils/battleReportCardWidth';

function TruncatedChapterPreview({ text }: { text: string }) {
  const [copyStatus, setCopyStatus] = useState('');
  return (
    <section className="input-group space-y-3" aria-label="未保存的截断正文">
      <h3 className="font-semibold">本次收到的正文</h3>
      <p className="text-sm">本章未保存，角色状态未更新。切换章节或重新生成前，请先复制或下载正文。</p>
      <pre tabIndex={0} className="max-h-80 overflow-auto whitespace-pre-wrap break-all text-sm">{text}</pre>
      <div className="flex flex-wrap items-center gap-2">
        <GenerationActionButton onClick={async (event) => {
          const button = event.currentTarget;
          const copied = await copyTextToClipboard(text, () => button.isConnected);
          setCopyStatus(copied ? '正文已复制' : '复制失败，请手动选择正文或下载。');
        }}>
          <Copy aria-hidden="true" size={16} />复制正文
        </GenerationActionButton>
        <GenerationActionButton onClick={() =>
          downloadBlob(new Blob([text], { type: 'text/plain;charset=utf-8' }), '连续战报-未保存正文.txt')}>
          <Download aria-hidden="true" size={16} />下载纯文本
        </GenerationActionButton>
        <span role="status" className="text-sm">{copyStatus}</span>
      </div>
    </section>
  );
}

const actionLabelMap = {
  start: '首章',
  continue: '续写',
  branch: '分支',
  rewrite: '重写',
} as const;

const formatProviderSource = (session: BattleStorySessionRecord | null): string => {
  if (!session) return '—';
  const modeText = session.source.providerMode === 'custom' ? '自定义通道' : '系统通道';
  const providerId = session.source.providerId?.trim() || 'system';
  const modelId = session.source.modelId?.trim() || 'default';
  return `${modeText}｜${providerId}｜${modelId}`;
};

const buildMetaDebugSummary = (
  debug: BattleStoryChapterCardSnapshot['streamUpdateMetaDebug'] | null | undefined
): string | null => {
  if (!debug) return null;
  const sourceLabel = debug.source === 'sse' ? 'SSE' : '内联回填';
  const parseLabel = formatStreamMetaStatus(debug);
  const rawLabel = debug.raw ? (debug.rawTruncated ? 'raw 已截断' : 'raw 可用') : 'raw 缺失';
  return `${sourceLabel}｜${parseLabel}｜${rawLabel}`;
};

const toCodeFenceMarkdown = (content: string, language?: string): string => {
  const prefix = language ? `\`\`\`${language}` : '```';
  return `${prefix}\n${content}\n\`\`\``;
};

function BattleStoryMetaDebugPanel(props: {
  debug: BattleStoryChapterCardSnapshot['streamUpdateMetaDebug'] | null | undefined;
  storageKey: string;
  title?: string;
}) {
  const { debug, storageKey, title = '章节元数据' } = props;
  if (!debug) return null;

  const parsedMetaJson = debug.meta ? JSON.stringify(debug.meta, null, 2) : '';
  const summary = buildMetaDebugSummary(debug);

  return (
    <CollapsibleSection
      title={title}
      description={summary ?? undefined}
      defaultOpen={false}
      storageKey={storageKey}
      variant="panel"
    >
      <div className="space-y-3 text-sm text-gray-600">
        {debug.error ? (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-3">
            <div className="font-medium text-amber-800">错误信息</div>
            <div className="mt-1 whitespace-pre-wrap break-words">{debug.error}</div>
          </div>
        ) : null}
        {parsedMetaJson ? (
          <div>
            <div className="font-medium text-gray-700">解析结果（parsed meta）</div>
            <div className="mt-1 rounded-lg border border-gray-200 bg-white p-3">
              <MarkdownBlock content={toCodeFenceMarkdown(parsedMetaJson, 'json')} variant="light" />
            </div>
          </div>
        ) : null}
        {debug.raw ? (
          <div>
            <div className="font-medium text-gray-700">
              原始输出（raw meta）{debug.rawTruncated ? '（已截断）' : ''}
            </div>
            <div className="mt-1 rounded-lg border border-gray-200 bg-white p-3">
              <MarkdownBlock content={toCodeFenceMarkdown(debug.raw)} variant="light" />
            </div>
          </div>
        ) : null}
      </div>
    </CollapsibleSection>
  );
}

function ChapterPreviewSection(props: {
  chapter: BattleStoryChapterRecord | null;
  snapshot: BattleStoryChapterCardSnapshot | null;
  scenarioName?: string;
  mode?: BattleStorySessionRecord['source']['mode'];
  onSaveImage?: (imageUrl: string) => void;
  cardWidthPx?: number | null;
}) {
  const { chapter, snapshot, scenarioName, mode, onSaveImage, cardWidthPx } = props;

  if (!chapter) {
    return (
      <div className="rounded-2xl border border-dashed border-gray-300 bg-gray-50 px-6 py-10 text-sm text-gray-500">
        选择一章即可查看完整战报卡片；创建首章后，还可以继续续写、分支和重写最后一章。
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-gray-500">
        <span>{formatDateTime(chapter.createdAt)}</span>
        <span>{actionLabelMap[chapter.action]}</span>
        {chapter.deterministicDigest.winner ? <span>胜利者：{chapter.deterministicDigest.winner}</span> : null}
        {chapter.generationId ? <span>生成记录：{chapter.generationId}</span> : null}
      </div>
      <BattleStoryContentPreview
        key={chapter.id}
        characterCount={chapter.markdown.length}
        exportAction={
          <button
            type="button"
            className="rounded-lg border border-amber-300 bg-white px-3 py-2 font-semibold"
            onClick={() => createWebBattleReportPorts(onSaveImage).downloadMarkdown?.(
              buildBattleStoryExportChapterMarkdown({
                markdown: chapter.markdown,
                adjudicationResults: snapshot?.adjudicationResults,
              }),
              `连续战报_第${chapter.index}章.md`,
            )}
          >
            导出本章
          </button>
        }
      >
        <StreamingBattleReportCard
          content={chapter.markdown}
          onSaveImage={onSaveImage}
          mode={mode}
          scenarioName={scenarioName}
          reporterInfo={snapshot?.reporterInfo ?? null}
          userGuidance={snapshot?.userGuidance ?? null}
          characterGuidances={snapshot?.characterGuidances ?? null}
          adjudicationResults={snapshot?.adjudicationResults ?? null}
          aiUsage={snapshot?.aiUsage ?? null}
          aiModel={snapshot?.aiModel ?? null}
          narrativeHistoryReadCount={snapshot?.narrativeHistoryReadCount ?? null}
          aiReasoning={snapshot?.aiReasoning ?? null}
          cardWidthPx={cardWidthPx}
        />
      </BattleStoryContentPreview>
    </div>
  );
}

export function BattleStorySessionPanel(props: {
  onSaveImage?: (imageUrl: string) => void;
}) {
  const { onSaveImage } = props;
  const [showBranchChainModal, setShowBranchChainModal] = useState(false);
  const battleReportCardWidthPx = useBattleStore((state) => resolveBattleReportCardManualWidthPx(state.settings));
  const {
    isReady,
    pendingCompletedChapter,
    pendingRoleOutcome,
    handleRetryStoryRoles,
    handleKeepOriginalStoryRoles,
    handleExportCompletedOutput,
    handleDiscardCompletedOutput,
    isSavingChapter,
    hasUnreadSavedChapter,
    handleReloadSavedChapter,
    pendingSaveAsNewSession,
    pendingSaveUnknown,
    handleSavePendingAsNewSession,
    handleRetrySaveChapter,
    handleExportPendingChapter,
    handleDiscardPendingChapter,
    storageError,
    actionError,
    notice,
    sessions,
    activeSession,
    chapters,
    latestActiveChapter,
    selectedChapter,
    selectedChapterIsLatest,
    selectedChapterId,
    setSelectedChapterId,
    isGenerating,
    generatingAction,
    streamingMarkdown,
    truncatedChapterText,
    resultSectionRef,
    streamSoftTimeoutWarning,
    streamCardSnapshot,
    streamChapterIndex,
    isRefreshingSummary,
    isDeletingSession,
    isCooldown,
    remainingTime,
    providerCooldownMode,
    otherRemainingTime,
    draftChapterPlanMode,
    setDraftChapterPlanMode,
    draftChapterPlanInput,
    setDraftChapterPlanInput,
    draftChapterPlan,
    draftChapterPlanInputError,
    scenarioChapterPlanConfig,
    activeChapterProgressText,
    activeChapterPlanSourceLabel,
    hasReachedActiveChapterPlanLimit,
    canStartFromArena,
    startDisabledReason,
    continueDisabledReason,
    branchDisabledReason,
    selectedBranchDisabledReason,
    selectedRewriteDisabledReason,
    selectedDeleteDisabledReason,
    stopGeneration,
    handleStartSession,
    handleContinueSession,
    handleBranchSession,
    handleBranchSelectedChapter,
    handleRewriteLastChapter,
    handleRewriteSelectedChapter,
    handleDeleteSelectedChapter,
    handleSelectSession,
    handleDeleteSession,
    deleteSessionTarget, deleteSessionPreparing, deleteSessionBusy, deleteSessionMode, deleteSessionMessage,
    deleteSessionDialogOpen, deleteSessionNotice, deleteSessionBlocksActive,
    chapterDeletionNotice, chapterDeletionPending, chapterDeletionBusy, handleObserveChapterDeletion,
    handleCancelDeleteSession, handleConfirmDeleteSession, handleObserveDeleteSession, handleExportDeleteSession,
    handleRefreshSessionDirectory,
    handleExportMarkdown,
  } = useBattleStorySession();

  const activeChapterCount = chapters.length;
  const summaryCoverageText = activeSession?.summaryMeta
    ? `已摘要到第 ${activeSession.summaryMeta.coveredUntilChapterIndex} 章`
    : '尚未生成章节摘要';
  const scenarioName = resolveBattleStoryScenarioName(activeSession);
  const selectedChapterSnapshot = resolveBattleStoryChapterCardSnapshot(selectedChapter);
  const streamMetaDebug = streamCardSnapshot?.streamUpdateMetaDebug ?? null;
  const selectedMetaDebug = selectedChapterSnapshot?.streamUpdateMetaDebug ?? null;
  const liveCardContent =
    streamingMarkdown.trim() ||
    `# 第 ${streamChapterIndex ?? '?'} 章\n\n正在等待模型返回正文...`;
  const selectedRewriteButtonText = selectedChapter
    ? (selectedChapterIsLatest ? '重写本章' : '重写本章并截断后续')
    : '重写所选章节';
  const selectedDeleteButtonText = selectedChapter
    ? (selectedChapter.index === 1
        ? '删除整个会话'
        : selectedChapterIsLatest
          ? '删除本章'
          : '删除本章及后续')
    : '删除所选章节';
  const hasParentBranch = Boolean(activeSession?.branchOf?.sessionId);
  const hasChildBranches = useMemo(
    () => sessions.some((session) => session.branchOf?.sessionId === activeSession?.id),
    [activeSession?.id, sessions]
  );

  const selectedChapterActions = selectedChapter ? (
    <div className="rounded-2xl border border-gray-200 bg-white p-4">
      <div className="text-sm font-semibold text-gray-800">所选章节操作</div>
      <div className="mt-1 text-xs text-gray-500">
        如果想保留原路线，优先创建分支；中间章节重写或删除会截断其后续，本地会话链会改变，但服务端历史战报记录不会删除。
      </div>
      <BattleStoryActions className="mt-4 flex flex-wrap gap-2">
        <BattleStoryBranchAction
          variant="selected"
          chapterIndex={selectedChapter.index}
          onClick={() => void handleBranchSelectedChapter()}
          disabled={deleteSessionBlocksActive || Boolean(pendingCompletedChapter || pendingRoleOutcome) || isSavingChapter || isGenerating || isDeletingSession || isCooldown || !selectedChapter || Boolean(selectedBranchDisabledReason)}
          busy={isGenerating && generatingAction === 'branch'}
          cooldownSeconds={isCooldown ? remainingTime : null}
          title={
            isCooldown
              ? `冷却中，请等待 ${remainingTime} 秒`
              : (selectedBranchDisabledReason ?? '以当前所选章节为锚点创建新分支会话')
          }
        />
        <button
          type="button"
          onClick={() => void handleRewriteSelectedChapter()}
          disabled={deleteSessionBlocksActive || Boolean(pendingCompletedChapter || pendingRoleOutcome) || isSavingChapter || isGenerating || isDeletingSession || isCooldown || !selectedChapter || Boolean(selectedRewriteDisabledReason)}
          className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-60"
          title={
            isCooldown
              ? `冷却中，请等待 ${remainingTime} 秒`
              : (selectedRewriteDisabledReason ?? '重写当前所选章节；若不是最后一章，会同时截断后续')
          }
        >
          {isGenerating && generatingAction === 'rewrite'
            ? '正在重写章节...'
            : (isCooldown ? `冷却中 ${remainingTime}s` : selectedRewriteButtonText)}
        </button>
        <button
          type="button"
          onClick={() => void handleDeleteSelectedChapter()}
          disabled={deleteSessionBlocksActive || Boolean(pendingCompletedChapter || pendingRoleOutcome) || isSavingChapter || isGenerating || isDeletingSession || !selectedChapter || Boolean(selectedDeleteDisabledReason)}
          className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm font-semibold text-red-700 hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-60"
          title={selectedDeleteDisabledReason ?? '删除当前所选章节；若不是最后一章，会同时删除其后续章节'}
        >
          {isDeletingSession ? '正在删除...' : selectedDeleteButtonText}
        </button>
      </BattleStoryActions>
    </div>
  ) : null;
  const chapterPreview = (
    <ChapterPreviewSection
      chapter={selectedChapter}
      snapshot={selectedChapterSnapshot}
      scenarioName={scenarioName}
      mode={activeSession?.source.mode}
      onSaveImage={onSaveImage}
      cardWidthPx={battleReportCardWidthPx}
    />
  );

  return (
    <div
      className="relative left-1/2 mt-6 max-w-none -translate-x-1/2 rounded-[24px] border p-5 sm:p-6"
      style={{
        width: 'min(1180px, calc(100vw - 2rem))',
        background: 'var(--app-surface-90)',
        borderColor: 'var(--app-border-strong)',
        boxShadow: 'var(--app-card-shadow)',
        backdropFilter: 'blur(10px)',
      }}
    >
      <CollapsibleSection
        title="连续战报会话"
        description="本地 IndexedDB 持久化，可连续续写、分支和重写最后一章"
        defaultOpen
        storageKey="arena.section.battleStorySession.open"
        variant="plain"
        titleClassName="text-lg font-bold text-gray-800"
        headerClassName="mb-3"
      >
        <div className="space-y-5">
          <BattleStoryChapterPlanControl
            mode={draftChapterPlanMode} input={draftChapterPlanInput} plan={draftChapterPlan}
            scenarioPlan={scenarioChapterPlanConfig} locked={scenarioChapterPlanConfig?.planMode === 'fixed'}
            error={draftChapterPlanInputError} onModeChange={setDraftChapterPlanMode} onInputChange={setDraftChapterPlanInput}
          />

          <BattleStoryActions>
            <button
              type="button"
              onClick={() => void handleStartSession()}
              disabled={Boolean(pendingCompletedChapter || pendingRoleOutcome) || isSavingChapter || isGenerating || isDeletingSession || isCooldown || !canStartFromArena}
              className="rounded-lg bg-emerald-600 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60"
              title={
                isCooldown
                  ? `冷却中，请等待 ${remainingTime} 秒`
                  : (startDisabledReason ?? '基于当前竞技场配置创建新的连续战报会话')
              }
            >
              {isGenerating && generatingAction === 'start'
                ? '正在生成首章...'
                : (isCooldown ? `冷却中 ${remainingTime}s` : '新建连续战报')}
            </button>
            <button
              type="button"
              onClick={() => void handleContinueSession()}
              disabled={deleteSessionBlocksActive || Boolean(pendingCompletedChapter || pendingRoleOutcome) || isSavingChapter || isGenerating || isDeletingSession || isCooldown || !activeSession || !latestActiveChapter || hasReachedActiveChapterPlanLimit}
              className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-60"
              title={
                isCooldown
                  ? `冷却中，请等待 ${remainingTime} 秒`
                  : (continueDisabledReason ?? '在当前会话结尾继续续写下一章')
              }
            >
              {isGenerating && generatingAction === 'continue'
                ? '正在续写...'
                : (isCooldown ? `冷却中 ${remainingTime}s` : '继续续写')}
            </button>
            <BattleStoryBranchAction
              variant="tail"
              onClick={() => void handleBranchSession()}
              disabled={deleteSessionBlocksActive || Boolean(pendingCompletedChapter || pendingRoleOutcome) || isSavingChapter || isGenerating || isDeletingSession || isCooldown || !activeSession || !latestActiveChapter || hasReachedActiveChapterPlanLimit}
              busy={isGenerating && generatingAction === 'branch'}
              cooldownSeconds={isCooldown ? remainingTime : null}
              title={
                isCooldown
                  ? `冷却中，请等待 ${remainingTime} 秒`
                  : (branchDisabledReason ?? '以当前结尾为基础复制一条分支会话')
              }
            />
            <button
              type="button"
              onClick={() => void handleRewriteLastChapter()}
              disabled={deleteSessionBlocksActive || Boolean(pendingCompletedChapter || pendingRoleOutcome) || isSavingChapter || isGenerating || isDeletingSession || isCooldown || !activeSession || !latestActiveChapter}
              className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-60"
              title={
                isCooldown
                  ? `冷却中，请等待 ${remainingTime} 秒`
                  : (activeSession ? '重写当前会话的最后一章' : '请先选择或创建会话')
              }
            >
              {isGenerating && generatingAction === 'rewrite'
                ? '正在重写...'
                : (isCooldown ? `冷却中 ${remainingTime}s` : '重写最后一章')}
            </button>
            <button
              type="button"
              onClick={handleExportMarkdown}
              disabled={!activeSession || activeChapterCount === 0 || isDeletingSession}
              className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-60"
            >
              导出 Markdown
            </button>
            <BattleStoryDeleteSessionControls
              target={deleteSessionTarget ? { sessionId: deleteSessionTarget.id, title: formatBattleStoryDisplayTitle(deleteSessionTarget.title), chapterCount: deleteSessionTarget.chapterCount } : null}
              disabledReason={pendingCompletedChapter || pendingRoleOutcome ? '请先处理或导出未保存的作品' : isSavingChapter || isGenerating ? '请等待当前生成或保存完成' : !activeSession ? '请先选择一个本机会话' : null}
              open={deleteSessionDialogOpen}
              preparing={deleteSessionPreparing} busy={deleteSessionBusy} mode={deleteSessionMode} message={deleteSessionMessage}
              onRequest={() => void handleDeleteSession(activeSession?.id)} onCancel={handleCancelDeleteSession}
              onConfirm={() => void handleConfirmDeleteSession()} onObserve={() => void handleObserveDeleteSession()}
              onExport={() => void handleExportDeleteSession()} />
            {isGenerating ? (
              <StreamStopButton
                onClick={stopGeneration}
                compact
                label="停止生成"
              />
            ) : null}
          </BattleStoryActions>
          {isGenerating && streamSoftTimeoutWarning ? (
            <div
              className="mt-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900"
              role="status"
            >
              ⚠️ {streamSoftTimeoutWarning}
            </div>
          ) : null}
          <ProviderCooldownNotice
            currentMode={providerCooldownMode}
            currentIsCooldown={isCooldown}
            otherRemainingTime={otherRemainingTime}
            className="mt-2 text-xs text-amber-700"
          />

          {!isReady ? (
            <div className="rounded-lg border border-gray-200 bg-gray-50 px-4 py-3 text-sm text-gray-600">
              正在读取本地连续战报会话...
            </div>
          ) : null}

          {storageError ? (
            <ErrorMessageBox message={storageError} />
          ) : null}

          {pendingCompletedChapter ? (
            <BattleStoryPendingOutcome
              heading={isSavingChapter ? '正在保存已完成的章节...' : pendingSaveUnknown ? '生成完成，保存状态待确认' : '正文已完成，尚未保存'}
              detail={<>《{formatBattleStoryDisplayTitle(pendingCompletedChapter.title)}》暂存在当前页面，离开或刷新会丢失。可以重试保存，或先导出正文。</>}
              exportAction={<button type="button" onClick={handleExportPendingChapter}
                className="rounded-lg border border-amber-300 bg-white px-3 py-2 font-semibold">导出本章</button>}
              saveActions={<>
                {pendingSaveAsNewSession ? (
                  <button type="button" disabled={isSavingChapter} onClick={() => void handleSavePendingAsNewSession()}
                    className="rounded-lg border border-amber-300 bg-white px-3 py-2 font-semibold disabled:opacity-60">另存为新会话</button>
                ) : (
                  <button type="button" disabled={isSavingChapter} onClick={() => void handleRetrySaveChapter()}
                    className="rounded-lg border border-amber-300 bg-white px-3 py-2 font-semibold disabled:opacity-60">{pendingSaveUnknown ? '查询保存结果' : '重试保存'}</button>
                )}
                <button type="button" disabled={isSavingChapter} onClick={handleDiscardPendingChapter}
                  className="rounded-lg border border-amber-300 bg-white px-3 py-2 disabled:opacity-60">丢弃本章</button>
              </>}
            >
              <details className="mt-3">
                <summary className="cursor-pointer">查看未保存的章节</summary>
                <div className="mt-3"><ChapterPreviewSection chapter={pendingCompletedChapter} snapshot={pendingCompletedChapter.cardSnapshot ?? null} onSaveImage={onSaveImage} cardWidthPx={battleReportCardWidthPx} /></div>
              </details>
            </BattleStoryPendingOutcome>
          ) : null}

          {hasUnreadSavedChapter ? (
            <button type="button" onClick={() => void handleReloadSavedChapter()}
              className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-900">重新读取已保存章节</button>
          ) : null}

          {actionError ? (
            <div className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">{actionError}</div>
          ) : null}
          {!isGenerating && truncatedChapterText ? <TruncatedChapterPreview text={truncatedChapterText} /> : null}

          {chapterDeletionNotice ? (
            <div role="status" className="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-700">
              <p>{chapterDeletionNotice}</p>
              {chapterDeletionPending ? <button type="button" disabled={chapterDeletionBusy}
                onClick={() => void handleObserveChapterDeletion()}
                className="mt-2 rounded-lg border border-amber-300 bg-white px-3 py-2 font-semibold disabled:opacity-60">
                {chapterDeletionBusy ? '正在只读核对...' : '只读核对截尾状态'}
              </button> : null}
            </div>
          ) : null}

          {deleteSessionNotice ? <div role="status" className="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-700">{deleteSessionNotice}</div> : null}

          {notice ? (
            <div className="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-700">{notice}</div>
          ) : null}

          <div className="grid gap-5 xl:grid-cols-[minmax(300px,360px)_minmax(0,1fr)] xl:items-start">
            <div className="space-y-4">
              <section className="rounded-2xl border border-gray-200 bg-gray-50 p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="text-sm font-semibold text-gray-800">当前会话元数据</div>
                    <div className="mt-1 text-base font-semibold text-gray-900">
                      {activeSession ? formatBattleStoryDisplayTitle(activeSession.title) : '当前未选择会话'}
                    </div>
                  </div>
                  {activeSession?.branchOf ? (
                    <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700">
                      {formatBattleStoryDisplayTitle(activeSession.branchLabel || '分支会话')}
                    </span>
                  ) : null}
                </div>
                <div className="mt-4 space-y-2 text-sm text-gray-600">
                  <div className="flex items-start justify-between gap-4">
                    <span className="text-gray-500">会话更新时间</span>
                    <span className="text-right text-gray-700">
                      {activeSession ? formatDateTime(activeSession.updatedAt) : '—'}
                    </span>
                  </div>
                  <div className="flex items-start justify-between gap-4">
                    <span className="text-gray-500">章节进度</span>
                    <span className="text-right text-gray-700">{activeSession ? activeChapterProgressText : '0 章'}</span>
                  </div>
                  {activeSession?.chapterPlan ? (
                    <div className="flex items-start justify-between gap-4">
                      <span className="text-gray-500">规划来源</span>
                      <span className="text-right text-gray-700">
                        {activeChapterPlanSourceLabel}
                        {hasReachedActiveChapterPlanLimit ? '｜已完成' : ''}
                      </span>
                    </div>
                  ) : null}
                  {activeSession?.chapterPlan ? (
                    <div className="flex items-start justify-between gap-4">
                      <span className="text-gray-500">下一步约束</span>
                      <span className="max-w-[16rem] text-right text-gray-700">
                        {hasReachedActiveChapterPlanLimit
                          ? '已到章节上限，仅可重写最后一章'
                          : `最多到第 ${activeSession.chapterPlan.totalChapters} 章`}
                      </span>
                    </div>
                  ) : null}
                  <div className="flex items-start justify-between gap-4">
                    <span className="text-gray-500">摘要状态</span>
                    <span className="text-right text-gray-700">{activeSession ? summaryCoverageText : '—'}</span>
                  </div>
                  <div className="flex items-start justify-between gap-4">
                    <span className="text-gray-500">模型通道</span>
                    <span className="max-w-[16rem] text-right text-gray-700">
                      {formatProviderSource(activeSession)}
                    </span>
                  </div>
                  <div className="flex items-start justify-between gap-4">
                    <span className="text-gray-500">本地存储</span>
                    <span className="text-right text-gray-700">仅当前浏览器可见</span>
                  </div>
                  {activeSession?.branchOf ? (
                    <div className="flex items-start justify-between gap-4">
                      <span className="text-gray-500">分支来源</span>
                      <span className="max-w-[16rem] text-right text-gray-700">
                        {`第 ${activeSession.branchOf.chapterIndex} 章`}
                        {activeSession.branchOf.chapterTitle ? `《${formatBattleStoryDisplayTitle(activeSession.branchOf.chapterTitle)}》` : ''}
                      </span>
                    </div>
                  ) : null}
                  {activeSession?.branchOf ? (
                    <div className="flex items-start justify-between gap-4">
                      <span className="text-gray-500">父会话 ID</span>
                      <span className="max-w-[16rem] break-all text-right text-gray-700">{activeSession.branchOf.sessionId}</span>
                    </div>
                  ) : null}
                  {activeSession && (hasParentBranch || hasChildBranches) ? (
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700">
                      <div className="flex items-center justify-between gap-3">
                        <span>当前会话存在分支链，可查看父链与子分支。</span>
                        <BattleStoryBranchChainButton onClick={() => setShowBranchChainModal(true)} />
                      </div>
                    </div>
                  ) : null}
                  {isRefreshingSummary ? (
                    <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-700">
                      章节摘要正在后台刷新...
                    </div>
                  ) : null}
                </div>
              </section>

              <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-1">
                <BattleStorySessionDirectory
                  footer={<button type="button" className="mt-3 rounded-lg border px-3 py-2 text-sm" onClick={() => void handleRefreshSessionDirectory()}>刷新故事目录</button>}
                  rows={sessions.map((session) => ({
                    id: session.id,
                    title: formatBattleStoryDisplayTitle(session.title),
                    description: <>
                      {formatDateTime(session.updatedAt)}｜
                      {formatBattleStoryChapterProgress({
                        completedChapterCount: session.chapterCount,
                        chapterPlan: session.chapterPlan,
                      })}
                      {session.branchOf ? `｜${formatBattleStoryDisplayTitle(session.branchLabel || '分支')}` : ''}
                    </>,
                  }))}
                  selectedId={activeSession?.id ?? null}
                  onSelect={(id) => void handleSelectSession(id)}
                />
                <BattleStoryChapterDirectory
                  rows={chapters.map((chapter) => ({
                    id: chapter.id,
                    title: <>第 {chapter.index} 章 · {formatBattleStoryDisplayTitle(chapter.title)}</>,
                    description: <>{actionLabelMap[chapter.action]}｜{formatDateTime(chapter.createdAt)}</>,
                  }))}
                  selectedId={selectedChapterId || latestActiveChapter?.id || null}
                  onSelect={setSelectedChapterId}
                />
              </div>
            </div>

            <div ref={resultSectionRef} className="min-w-0 space-y-4">
              {pendingRoleOutcome ? <BattleStoryPendingOutcome
                heading={pendingRoleOutcome.legacySaveState === 'unknown' ? '正文已完成，保存状态待确认' : pendingRoleOutcome.legacySaveState === 'saving' ? '正在保存已完成的章节...' : undefined}
                detail={<>第 {pendingRoleOutcome.output.chapterIndex} 章 · {actionLabelMap[pendingRoleOutcome.action]}。完整正文暂存在当前页面，离开或刷新会丢失。角色同步重试只处理原生成结果。{pendingRoleOutcome.legacySaveState === 'unknown' ? '分支或重写可能已部分写入，请导出正文并核对本地会话；此处不重复写入。' : null}</>}
                roleResolution={pendingRoleOutcome.role}
                roleBusy={pendingRoleOutcome.roleBusy}
                canRetryRole={pendingRoleOutcome.canResolveRoles}
                canKeepOriginal={pendingRoleOutcome.canResolveRoles}
                onRetryRole={() => void handleRetryStoryRoles()}
                onKeepOriginal={handleKeepOriginalStoryRoles}
                exportAction={<button type="button" onClick={handleExportCompletedOutput}
                  className="rounded-lg border border-amber-300 bg-white px-3 py-2 font-semibold">导出本章</button>}
                saveActions={<button type="button" disabled={!pendingRoleOutcome.canDiscard} onClick={handleDiscardCompletedOutput}
                  className="rounded-lg border border-amber-300 bg-white px-3 py-2 disabled:opacity-60">丢弃本章</button>}
              >
                <BattleStoryContentPreview characterCount={pendingRoleOutcome.output.markdown.length}>
                  <StreamingBattleReportCard
                    content={pendingRoleOutcome.output.markdown}
                    mode={pendingRoleOutcome.source.mode}
                    onSaveImage={onSaveImage}
                    reporterInfo={pendingRoleOutcome.output.cardSnapshot?.reporterInfo ?? null}
                    adjudicationResults={pendingRoleOutcome.output.cardSnapshot?.adjudicationResults ?? null}
                    narrativeHistoryReadCount={pendingRoleOutcome.output.cardSnapshot?.narrativeHistoryReadCount ?? null}
                    aiReasoning={pendingRoleOutcome.output.cardSnapshot?.aiReasoning ?? null}
                    aiUsage={pendingRoleOutcome.output.cardSnapshot?.aiUsage ?? null}
                    aiModel={pendingRoleOutcome.output.cardSnapshot?.aiModel ?? null}
                    userGuidance={pendingRoleOutcome.output.cardSnapshot?.userGuidance ?? null}
                    characterGuidances={pendingRoleOutcome.output.cardSnapshot?.characterGuidances ?? null}
                    cardWidthPx={battleReportCardWidthPx}
                    isStreaming={false}
                  />
                </BattleStoryContentPreview>
              </BattleStoryPendingOutcome> : null}
              {isGenerating ? (
                <div className="space-y-4">
                  <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4">
                    <div className="text-sm font-semibold text-emerald-800">
                      正在生成
                      {streamChapterIndex ? `第 ${streamChapterIndex} 章` : '新章节'}
                      {generatingAction ? ` · ${actionLabelMap[generatingAction]}` : ''}
                    </div>
                    <div className="mt-1 text-xs text-emerald-700">
                      章节正文、模型思考与流式元数据会在这里实时更新。
                    </div>
                  </div>
                  <BattleStoryContentPreview
                    characterCount={liveCardContent.length}
                    exportAction={
                      <button
                        type="button"
                        className="rounded-lg border border-amber-300 bg-white px-3 py-2 font-semibold"
                        onClick={() => createWebBattleReportPorts(onSaveImage).downloadMarkdown?.(
                          streamingMarkdown,
                          `连续战报_第${streamChapterIndex ?? '当前'}章_当前正文.md`,
                        )}
                      >
                        导出当前正文
                      </button>
                    }
                  >
                    <StreamingBattleReportCard
                      content={liveCardContent}
                      onSaveImage={onSaveImage}
                      mode={activeSession?.source.mode}
                      scenarioName={scenarioName}
                      reporterInfo={streamCardSnapshot?.reporterInfo ?? null}
                      userGuidance={streamCardSnapshot?.userGuidance ?? null}
                      characterGuidances={streamCardSnapshot?.characterGuidances ?? null}
                      adjudicationResults={streamCardSnapshot?.adjudicationResults ?? null}
                      aiUsage={streamCardSnapshot?.aiUsage ?? null}
                      aiModel={streamCardSnapshot?.aiModel ?? null}
                      narrativeHistoryReadCount={streamCardSnapshot?.narrativeHistoryReadCount ?? null}
                      aiReasoning={streamCardSnapshot?.aiReasoning ?? null}
                      isStreaming
                      softTimeoutWarning={streamSoftTimeoutWarning}
                      onStopGeneration={stopGeneration}
                      cardWidthPx={battleReportCardWidthPx}
                    />
                  </BattleStoryContentPreview>
                  <BattleStoryMetaDebugPanel
                    debug={streamMetaDebug}
                    storageKey="arena.section.battleStorySession.liveMetaDebug.open"
                    title="实时元数据"
                  />
                </div>
              ) : null}

              <BattleStoryChapterReader
                description="可在此处查看任意章节、下载 Markdown，并保存截图。"
                emptyContent={chapterPreview}
                state={selectedChapter ? {
                  status: 'loaded',
                  identity: { sessionId: selectedChapter.sessionId, chapterId: selectedChapter.id },
                  title: `章节预览｜第 ${selectedChapter.index} 章 · ${formatBattleStoryDisplayTitle(selectedChapter.title)}`,
                  actions: selectedChapterActions,
                  content: chapterPreview,
                  footer: <BattleStoryMetaDebugPanel
                    debug={selectedMetaDebug}
                    storageKey="arena.section.battleStorySession.selectedMetaDebug.open"
                  />,
                } : { status: 'unloaded' }}
              />
            </div>
          </div>
        </div>
      </CollapsibleSection>
      <BattleStoryBranchChainModal
        isOpen={showBranchChainModal}
        sessions={sessions}
        activeSession={activeSession}
        onSelectSession={(sessionId) => {
          void handleSelectSession(sessionId);
        }}
        onClose={() => setShowBranchChainModal(false)}
      />
    </div>
  );
}
