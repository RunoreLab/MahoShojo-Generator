// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BattleStorySessionPanel } from '@/components/arena/components/BattleStorySessionPanel';
import { copyTextToClipboard, downloadBlob } from '@mahoshojo/ui-web/client';
import type { useBattleStorySession } from '@/components/arena/hooks/useBattleStorySession';
import type { BattleStoryChapterRecord, BattleStorySessionRecord } from '@/lib/ai-session/battle-story/types';

// 真 Web panel + 共享视图；只在宿主 hook 边界注入状态，不模拟存储读取或为共享视图追加 props。
const fixture = vi.hoisted(() => ({ hook: {} as Partial<ReturnType<typeof useBattleStorySession>>, card: vi.fn(), download: vi.fn() }));
vi.mock('@mahoshojo/ui-web/client', async importOriginal => ({
  ...await importOriginal<typeof import('@mahoshojo/ui-web/client')>(),
  copyTextToClipboard: vi.fn().mockResolvedValue(true), downloadBlob: vi.fn(),
}));
vi.mock('@/components/arena/hooks/useBattleStorySession', () => ({ useBattleStorySession: () => fixture.hook }));
vi.mock('@/components/arena/stores/useBattleStore', () => ({ useBattleStore: (selector: (value: unknown) => unknown) => selector({ settings: { battleReportCardWidthMode: 'manual', battleReportCardWidthPx: 760 } }) }));
vi.mock('@/components/shared/CollapsibleSection', () => ({ CollapsibleSection: ({ children }: { children: ReactNode }) => <section>{children}</section> }));
vi.mock('@/components/ai/ProviderCooldownNotice', () => ({ ProviderCooldownNotice: () => <span>宿主冷却提示</span> }));
vi.mock('@/components/shared/battle-report-ports', () => ({ createWebBattleReportPorts: () => ({ downloadMarkdown: fixture.download }) }));
vi.mock('@/components/MarkdownBlock', () => ({ MarkdownBlock: ({ content }: { content: string }) => <pre>{content}</pre> }));
vi.mock('@/components/shared/StreamStopButton', () => ({ StreamStopButton: ({ onClick, label }: { onClick(): void; label: string }) => <button onClick={onClick}>{label}</button> }));
vi.mock('@/components/stream/StreamingBattleReportCard', () => ({ default: (props: Record<string, unknown>) => {
  fixture.card(props); return <article data-report-card>{String(props.content)}</article>;
} }));
vi.mock('@/components/arena/components/BattleStoryBranchChainModal', () => ({ BattleStoryBranchChainModal: () => null }));

let root: Root;
let container: HTMLDivElement;
let chapters: BattleStoryChapterRecord[];
let session: BattleStorySessionRecord;
const button = (label: string) => [...container.querySelectorAll('button')].find((item) => item.textContent === label)!;
const branchButton = (variant: 'tail' | 'selected') => container.querySelector<HTMLButtonElement>(`[data-story-branch-action="${variant}"]`)!;
const render = async () => { await act(async () => root.render(<BattleStorySessionPanel />)); };

beforeEach(() => {
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  chapters = [1, 2].map((index) => ({
    id: `chapter-${index}`, sessionId: 'session-A', index, action: index === 1 ? 'start' : 'continue', status: 'active',
    title: `章节${index}`, markdown: `完整正文${index}`, reportJson: {}, createdAt: 1_700_000_000_000,
    deterministicDigest: { chapterTitle: `章节${index}`, winner: '测试角色' },
    cardSnapshot: { userGuidance: `章节引导${index}`, reporterInfo: { name: '记录员', publication: '日报' }, aiModel: 'frozen-model', narrativeHistoryReadCount: 4 },
  }));
  session = {
    id: 'session-A', title: '会话 A', createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_001,
    source: { mode: 'daily', language: 'zh-CN', storyLength: 'standard', generationMode: 'stream' },
    seed: { combatants: [], settings: { readArenaHistory: false, writeArenaHistory: false, readCurrentState: false, writeCurrentState: false, readNarrativeHistory: false, writeNarrativeHistory: false } },
    workingCombatants: [], chapterCount: 2, lastChapterId: chapters[1]!.id,
  };
  fixture.hook = {
    isReady: true, sessions: [session], activeSession: session, chapters, latestActiveChapter: chapters[1],
    selectedChapter: chapters[0], selectedChapterId: chapters[0]!.id, selectedChapterIsLatest: false,
    streamingMarkdown: '', isGenerating: false, isCooldown: false, canStartFromArena: true,
    setDraftChapterPlanMode: vi.fn(), setDraftChapterPlanInput: vi.fn(),
    activeChapterProgressText: '2 章', draftChapterPlanMode: 'none', draftChapterPlanInput: '',
    setSelectedChapterId: vi.fn(), handleSelectSession: vi.fn(), handleBranchSelectedChapter: vi.fn(),
    handleRewriteSelectedChapter: vi.fn(), handleDeleteSelectedChapter: vi.fn(), handleStartSession: vi.fn(),
    handleContinueSession: vi.fn(), handleBranchSession: vi.fn(), handleRewriteLastChapter: vi.fn(),
    handleExportMarkdown: vi.fn(), handleDeleteSession: vi.fn(), handleRefreshSessionDirectory: vi.fn(), stopGeneration: vi.fn(),
  };
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });

describe('Web panel consumes the shared controlled story views', () => {
  it('截断正文按纯文本显示、复制和下载，不渲染模型标签', async () => {
    const text = '<img src=x onerror=alert(1)>未保存的正文';
    fixture.hook.truncatedChapterText = text;
    await render();
    const preview = container.querySelector('[aria-label="未保存的截断正文"]')!;
    expect(preview.querySelector('pre')?.textContent).toBe(text);
    expect(preview.querySelector('img')).toBeNull();
    await act(async () => button('复制正文').click());
    expect(copyTextToClipboard).toHaveBeenCalledWith(text, expect.any(Function));
    expect(preview.textContent).toContain('正文已复制');
    await act(async () => button('下载纯文本').click());
    expect(downloadBlob).toHaveBeenCalledWith(expect.objectContaining({ type: 'text/plain;charset=utf-8' }), '连续战报-未保存正文.txt');
  });
  it('keeps storage failures in the host alert without inventing directory or reader errors', async () => {
    await render();
    const refresh = button('刷新故事目录'); refresh.focus();
    const message = '读取本地连续战报会话失败。\n请保留现有章节。';
    fixture.hook.storageError = message;
    fixture.hook.actionError = '目录刷新失败，请稍后重读。';
    await render();
    const alert = container.querySelector('.error-message[role="alert"]')!;
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(alert.querySelector('.whitespace-pre-wrap')?.textContent).toBe(message);
    for (const title of ['本地会话', '章节列表']) {
      const directory = [...container.querySelectorAll('section')].find((node) => node.firstElementChild?.textContent?.startsWith(title))!;
      expect(directory.querySelector('[role="alert"], .error-message')).toBeNull();
    }
    expect(container.querySelector('[data-story-read-status="loaded"]')?.textContent).toContain('完整正文1');
    expect(container.querySelector('[data-story-read-status="error"]')).toBeNull();
    expect(document.activeElement).toBe(refresh);
    expect(fixture.hook.handleRefreshSessionDirectory).not.toHaveBeenCalled();
    expect(fixture.hook.handleSelectSession).not.toHaveBeenCalled();
    expect(fixture.hook.setSelectedChapterId).not.toHaveBeenCalled();

    fixture.hook.storageError = null; await render();
    // actionError 仍属宿主原路径，不能因共享纯 error 的样式替换而变成新 alert。
    expect(container.textContent).toContain(fixture.hook.actionError);
    expect(container.querySelector('[role="alert"], .error-message')).toBeNull();
    expect(document.activeElement).toBe(refresh);
    await act(async () => refresh.click());
    expect(fixture.hook.handleRefreshSessionDirectory).toHaveBeenCalledExactlyOnceWith();
  });

  it('keeps Web startup and unloaded selection outside shared error states', async () => {
    fixture.hook.isReady = false; fixture.hook.sessions = []; fixture.hook.activeSession = null;
    fixture.hook.chapters = []; fixture.hook.latestActiveChapter = null;
    fixture.hook.selectedChapter = null; fixture.hook.selectedChapterId = null;
    await render();
    const refresh = button('刷新故事目录'); refresh.focus();
    await render();
    // Web 目前没有传目录 loading/error 或 reader loading/error；保留宿主既有读取提示。
    expect(container.textContent).toContain('正在读取本地连续战报会话...');
    expect(container.querySelector('[data-story-read-status="unloaded"]')).not.toBeNull();
    expect(container.querySelector('[data-story-read-status="error"], [role="alert"], .error-message')).toBeNull();
    expect(fixture.card).not.toHaveBeenCalled();
    expect(fixture.hook.handleRefreshSessionDirectory).not.toHaveBeenCalled();
    expect(fixture.hook.handleSelectSession).not.toHaveBeenCalled();
    expect(fixture.hook.setSelectedChapterId).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(refresh);
  });

  it('keeps a selected older chapter and original card snapshot across list refresh and rerenders', async () => {
    await render();
    const reader = () => container.querySelector('[data-story-read-status="loaded"]')!;
    expect(reader().getAttribute('data-story-chapter-id')).toBe('chapter-1');
    expect(reader().textContent).toContain('章节预览｜第 1 章 · 章节1');
    expect(reader().textContent).toContain('完整正文1');
    expect(fixture.card).toHaveBeenLastCalledWith(expect.objectContaining({
      content: '完整正文1', userGuidance: '章节引导1', reporterInfo: { name: '记录员', publication: '日报' },
      aiModel: 'frozen-model', narrativeHistoryReadCount: 4, cardWidthPx: 760,
    }));
    fixture.hook.sessions = [{ ...session, updatedAt: session.updatedAt + 10 }]; fixture.hook.chapters = [...chapters]; await render();
    expect(reader().getAttribute('data-story-chapter-id')).toBe('chapter-1');
    expect(fixture.hook.setSelectedChapterId).not.toHaveBeenCalled();
    expect([...container.querySelectorAll('[aria-pressed="true"]')].filter(node => !node.closest('[aria-label="章节规划快捷选项"]'))).toHaveLength(2);
    const secondRow = [...container.querySelectorAll('button[aria-pressed]')].find((item) => item.textContent?.startsWith('第 2 章')) as HTMLButtonElement;
    await act(async () => secondRow.click());
    expect(fixture.hook.setSelectedChapterId).toHaveBeenCalledExactlyOnceWith('chapter-2');
    expect(reader().getAttribute('data-story-chapter-id')).toBe('chapter-1');
    const sessionRow = [...container.querySelectorAll<HTMLButtonElement>('button[aria-pressed="true"]')].find(node => !node.closest('[aria-label="章节规划快捷选项"]'))!;
    await act(async () => sessionRow.click()); expect(fixture.hook.handleSelectSession).toHaveBeenCalledExactlyOnceWith('session-A');
  });

  it('retains host branch/rewrite/delete actions, cooldown blocks and Markdown export', async () => {
    await render();
    await act(async () => {
      button('创建分支').click(); button('从第 1 章创建分支').click(); button('重写本章并截断后续').click(); button('删除整个会话').click(); button('导出 Markdown').click();
    });
    expect(fixture.hook.handleBranchSession).toHaveBeenCalledTimes(1);
    expect(fixture.hook.handleBranchSelectedChapter).toHaveBeenCalledTimes(1);
    expect(fixture.hook.handleRewriteSelectedChapter).toHaveBeenCalledTimes(1);
    expect(fixture.hook.handleDeleteSelectedChapter).toHaveBeenCalledTimes(1);
    expect(fixture.hook.handleExportMarkdown).toHaveBeenCalledTimes(1);
    fixture.hook.isCooldown = true; fixture.hook.remainingTime = 9; await render();
    const cooldownButtons = [...container.querySelectorAll('button')].filter((item) => item.textContent === '冷却中 9s');
    expect(cooldownButtons.length).toBeGreaterThan(0); expect(cooldownButtons.every((item) => item.disabled)).toBe(true);
    expect(button('导出 Markdown').disabled).toBe(false); expect(container.textContent).toContain('宿主冷却提示');
  });

  it.each([
    'deleteSessionBlocksActive', 'isSavingChapter', 'isGenerating', 'isDeletingSession',
  ] as const)('preserves both branch entry fences while %s', async (flag) => {
    fixture.hook[flag] = true; await render();
    for (const variant of ['tail', 'selected'] as const) {
      expect(branchButton(variant).disabled).toBe(true);
      await act(async () => branchButton(variant).click());
    }
    expect(fixture.hook.handleBranchSession).not.toHaveBeenCalled();
    expect(fixture.hook.handleBranchSelectedChapter).not.toHaveBeenCalled();
  });

  it('blocks both branch entries while a completed chapter remains unsaved', async () => {
    fixture.hook.pendingCompletedChapter = chapters[1]; await render();
    expect(branchButton('tail').disabled).toBe(true); expect(branchButton('selected').disabled).toBe(true);
    await act(async () => { branchButton('tail').click(); branchButton('selected').click(); });
    expect(fixture.hook.handleBranchSession).not.toHaveBeenCalled();
    expect(fixture.hook.handleBranchSelectedChapter).not.toHaveBeenCalled();
  });

  it('keeps role-unresolved completed output from starting either branch entry', async () => {
    fixture.hook.pendingRoleOutcome = {
      output: {
        markdown: '已经生成的完整正文', reportJson: {}, digest: { chapterTitle: '第三章' },
        chapterIndex: 3, generationId: 'original-generation', cardSnapshot: null,
        nextWorkingCombatants: [], selectionEpoch: 1,
      },
      role: { status: 'unresolved' }, source: session.source, action: 'continue',
      roleBusy: false, canResolveRoles: true, canDiscard: true,
    };
    await render();
    expect(branchButton('tail').disabled).toBe(true); expect(branchButton('selected').disabled).toBe(true);
    await act(async () => { branchButton('tail').click(); branchButton('selected').click(); });
    expect(fixture.hook.handleBranchSession).not.toHaveBeenCalled();
    expect(fixture.hook.handleBranchSelectedChapter).not.toHaveBeenCalled();
    expect(container.textContent).toContain('已经生成的完整正文');
  });

  it('keeps tail plan limits separate from a usable earlier selected anchor and preserves host reason titles', async () => {
    fixture.hook.hasReachedActiveChapterPlanLimit = true;
    fixture.hook.branchDisabledReason = '当前结尾已达到计划上限'; await render();
    expect(branchButton('tail').disabled).toBe(true); expect(branchButton('tail').title).toBe('当前结尾已达到计划上限');
    expect(branchButton('selected').disabled).toBe(false);
    await act(async () => branchButton('selected').click());
    expect(fixture.hook.handleBranchSelectedChapter).toHaveBeenCalledOnce();
    fixture.hook.selectedBranchDisabledReason = '当前所选章节不能作为分支锚点'; await render();
    expect(branchButton('selected').disabled).toBe(true);
    expect(branchButton('selected').title).toBe('当前所选章节不能作为分支锚点');
  });

  it('retains distinct busy labels and cooldown precedence without triggering callbacks on updates', async () => {
    fixture.hook.isGenerating = true; fixture.hook.generatingAction = 'branch';
    fixture.hook.isCooldown = true; fixture.hook.remainingTime = 6; await render();
    expect(branchButton('tail').textContent).toBe('正在分支...');
    expect(branchButton('selected').textContent).toBe('正在创建分支...');
    for (const variant of ['tail', 'selected'] as const) {
      expect(branchButton(variant).disabled).toBe(true);
      expect(branchButton(variant).title).toBe('冷却中，请等待 6 秒');
    }
    fixture.hook.isGenerating = false; fixture.hook.remainingTime = 0; await render();
    expect(branchButton('tail').textContent).toBe('冷却中 0s'); expect(branchButton('tail').disabled).toBe(true);
    expect(branchButton('selected').textContent).toBe('冷却中 0s'); expect(branchButton('selected').disabled).toBe(true);
    fixture.hook.isCooldown = false; fixture.hook.selectedChapter = chapters[1]; await render();
    expect(branchButton('selected').textContent).toBe('从第 2 章创建分支');
    expect(branchButton('tail').textContent).toBe('创建分支');
    expect(fixture.hook.handleBranchSession).not.toHaveBeenCalled();
    expect(fixture.hook.handleBranchSelectedChapter).not.toHaveBeenCalled();
  });

  it('keeps the tail unavailable without a loaded head and hides selected action without a selection', async () => {
    fixture.hook.latestActiveChapter = null; fixture.hook.selectedChapter = null; await render();
    expect(branchButton('tail').disabled).toBe(true); expect(branchButton('selected')).toBeNull();
    await act(async () => branchButton('tail').click()); expect(fixture.hook.handleBranchSession).not.toHaveBeenCalled();
  });

  it('preserves live host card rendering and stop while the shared reader retains the committed selection', async () => {
    fixture.hook.isGenerating = true; fixture.hook.generatingAction = 'continue'; fixture.hook.streamChapterIndex = 3;
    fixture.hook.streamingMarkdown = '尚未提交的第三章'; fixture.hook.streamCardSnapshot = { userGuidance: '本次输入' }; await render();
    expect(container.querySelectorAll('[data-report-card]')).toHaveLength(2);
    expect(fixture.card).toHaveBeenCalledWith(expect.objectContaining({ content: '尚未提交的第三章', userGuidance: '本次输入', isStreaming: true }));
    expect(container.querySelector('[data-story-chapter-id]')?.textContent).toContain('完整正文1');
    await act(async () => button('停止生成').click()); expect(fixture.hook.stopGeneration).toHaveBeenCalledTimes(1);
  });

  it('keeps large saved and pending bodies unmounted, shortens title DOM, and exports the untouched record', async () => {
    const originalTitle = '超长标题'.repeat(80_000) + '标题尾部';
    const originalBody = '# ' + originalTitle + '\n\n完整正文尾部';
    chapters[0]!.title = originalTitle; chapters[0]!.markdown = originalBody;
    session.title = originalTitle; fixture.hook.pendingCompletedChapter = chapters[0];
    fixture.hook.handleExportPendingChapter = vi.fn();
    fixture.hook.handleExportMarkdown = vi.fn(() => {
      expect(fixture.hook.selectedChapter?.markdown).toBe(originalBody);
      expect(fixture.hook.activeSession?.title).toBe(originalTitle);
    });
    await render();
    expect(fixture.card).not.toHaveBeenCalled();
    expect(container.textContent!.length).toBeLessThan(6000);
    expect(container.textContent).toContain('标题已缩短');
    expect(container.textContent).not.toContain('标题尾部');
    expect([...container.querySelectorAll('[title]')].every((element) => (element.getAttribute('title')?.length ?? 0) < 500)).toBe(true);
    await act(async () => button('导出 Markdown').click());
    expect(fixture.hook.handleExportMarkdown).toHaveBeenCalledTimes(1);
    const preview = container.querySelector('[data-story-read-status="loaded"]')!;
    await act(async () => (preview.querySelector('[data-story-content-preview] button') as HTMLButtonElement).click());
    expect(fixture.card).toHaveBeenLastCalledWith(expect.objectContaining({ content: originalBody }));
    expect(preview.querySelector('[data-report-card]')?.textContent).toBe(originalBody);
    await act(async () => (preview.querySelector('[data-story-content-preview] button') as HTMLButtonElement).click());
    expect(preview.querySelector('[data-report-card]')).toBeNull();
    expect(chapters[0]!.title).toBe(originalTitle); expect(chapters[0]!.markdown).toBe(originalBody);
  });

  it('guards the actual live card at the threshold while keeping stop and saved selection available', async () => {
    const liveBody = '文'.repeat(256 * 1024 + 1);
    fixture.hook.isGenerating = true; fixture.hook.generatingAction = 'continue';
    fixture.hook.streamChapterIndex = 3; fixture.hook.streamingMarkdown = liveBody;
    await render();
    expect(fixture.card).toHaveBeenCalledTimes(1);
    expect(fixture.card).toHaveBeenCalledWith(expect.objectContaining({ content: '完整正文1' }));
    expect(container.textContent).toContain('正文完整保留');
    await act(async () => button('导出当前正文').click());
    expect(fixture.download).toHaveBeenCalledExactlyOnceWith(liveBody, '连续战报_第3章_当前正文.md');
    expect(fixture.card).toHaveBeenCalledTimes(1);
    await act(async () => button('展开全文').click());
    expect(fixture.card).toHaveBeenCalledWith(expect.objectContaining({ content: liveBody, isStreaming: true }));
    await act(async () => button('停止生成').click()); expect(fixture.hook.stopGeneration).toHaveBeenCalledTimes(1);
    expect(fixture.hook.streamingMarkdown).toBe(liveBody);
  });


  it.each(['saved', 'pending', 'existing-adjudication'] as const)('exports the complete collapsed %s chapter with the established adjudication rules, without mounting its renderer', async (state) => {
    const body = '# 保留原章\n\n' + '正文'.repeat(140_000) + '\n末尾原文';
    const existing = state === 'existing-adjudication';
    const markdown = existing ? body + '\n\n## 随机判定记录\n原有判定' : body;
    chapters[0]!.markdown = markdown;
    chapters[0]!.cardSnapshot = { adjudicationResults: [{
      depth: 0, type: 'binary', description: '  通过大门  ', roll: 7, outcome: ' 成功 ', details: ' 投掷7 ',
    }] };
    if (state === 'pending') fixture.hook.pendingCompletedChapter = chapters[0];
    await render();
    expect(fixture.card).not.toHaveBeenCalled();
    const preview = state === 'pending'
      ? container.querySelector('details [data-story-content-preview]')!
      : container.querySelector('[data-story-read-status="loaded"] [data-story-content-preview]')!;
    const exportButton = [...preview.querySelectorAll('button')].find((item) => item.textContent === '导出本章')!;
    await act(async () => exportButton.click());
    const expected = existing ? markdown : markdown + '\n\n---\n\n## 随机判定记录\n- **事件**: 通过大门\n  - **结果**: 成功 (投掷7)';
    expect(fixture.download).toHaveBeenCalledExactlyOnceWith(expected, '连续战报_第1章.md');
    expect(fixture.card).not.toHaveBeenCalled();
    expect(fixture.hook.handleExportMarkdown).not.toHaveBeenCalled();
    expect(chapters[0]!.markdown).toBe(markdown);
  });

});


describe('Web real story panel chapter-planning adapter', () => {
  it('uses every shared shortcut without starting or modifying a story', async () => {
    await render();
    for (const count of [2, 3, 5, 8, 12]) {
      await act(async () => button(`${count} 章`).click());
      expect(fixture.hook.setDraftChapterPlanMode).toHaveBeenLastCalledWith('custom');
      expect(fixture.hook.setDraftChapterPlanInput).toHaveBeenLastCalledWith(String(count));
    }
    await act(async () => { button('自动').click(); button('不限制').click(); });
    expect(fixture.hook.setDraftChapterPlanMode).toHaveBeenLastCalledWith('none');
    expect(fixture.hook.handleStartSession).not.toHaveBeenCalled(); expect(fixture.hook.handleContinueSession).not.toHaveBeenCalled();
  });
  it('keeps fixed scenarios locked and supplies the existing invalid-input error', async () => {
    fixture.hook.scenarioChapterPlanConfig = { totalChapters: 5, planMode: 'fixed' };
    fixture.hook.draftChapterPlan = { totalChapters: 5, source: 'scenario', locked: true }; await render();
    const panel = () => container.querySelector('[aria-label="新会话章节规划"]')!;
    expect(panel().textContent).toContain('情景卡固定｜0 / 5');
    for (const item of panel().querySelectorAll('button')) { expect(item.disabled).toBe(true); await act(async () => item.click()); }
    expect(panel().querySelector('input')!.disabled).toBe(true); expect(fixture.hook.setDraftChapterPlanMode).not.toHaveBeenCalled();
    fixture.hook.scenarioChapterPlanConfig = null; fixture.hook.draftChapterPlan = null;
    fixture.hook.draftChapterPlanMode = 'custom'; fixture.hook.draftChapterPlanInput = '21';
    fixture.hook.draftChapterPlanInputError = '章节规划总数需为 1-20 的整数。';
    fixture.hook.canStartFromArena = false; fixture.hook.startDisabledReason = fixture.hook.draftChapterPlanInputError; await render();
    expect(panel().querySelector('[role=alert]')?.textContent).toBe(fixture.hook.draftChapterPlanInputError);
    expect(button('新建连续战报').disabled).toBe(true);
    await act(async () => button('新建连续战报').click()); expect(fixture.hook.handleStartSession).not.toHaveBeenCalled();
  });
  it('keeps Web next-story drafting available during an existing generation', async () => {
    fixture.hook.isGenerating = true; await render(); await act(async () => button('8 章').click());
    expect(fixture.hook.setDraftChapterPlanInput).toHaveBeenCalledExactlyOnceWith('8');
    expect(fixture.hook.handleStartSession).not.toHaveBeenCalled();
  });
});
