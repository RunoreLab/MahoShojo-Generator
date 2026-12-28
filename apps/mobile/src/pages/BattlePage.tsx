import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ARENA_CANONICAL_CAPABILITIES } from '@mahoshojo/contracts/arena-capabilities';
import { PRESET_LIST } from '@mahoshojo/domain/presets';
import {
  ArenaRosterImportPanel, BattleLiteHeaderView, BattleLitePageView, BattleModeSelector, CharacterPresetPicker,
  ScenarioPresetGridPicker, StoryOptionsPanel, type LanguageOption,
} from '@mahoshojo/ui-web/arena';
import { Button } from '@mahoshojo/ui-web/card-library';
import { useGeneratedResultAutoScroll } from '@mahoshojo/ui-web/details-controls';
import { cardRepository } from '../platform/cards';
import { readProfile, type DirectProfile } from '../platform/direct';
import { useLeaveGuard } from '../platform/navigation';
import { BattleReader } from './battle/BattleReader';
import { BattleLibrary, Roster } from './battle/Roster';
import {
  MAX_FIGHTERS, availableScenarios, battleMessages, checkInputSize, emptyBattle, readBattleJson, readFighterFiles, readFighters, readPreset, readScenario,
  readiness, type BattleDraft, type Fighter, type Source,
} from './battle/input';
import { downloadReport, readReportFile, requestBattle, type BattleReport } from './battle/report';

const grouped = {
  magicalGirl: PRESET_LIST.filter(preset => preset.type === 'magical-girl'),
  canshou: PRESET_LIST.filter(preset => preset.type === 'canshou'),
};
type Work = 'input' | 'generate' | 'export';
type Origin = Exclude<Source['kind'], 'file'>;
const defaultLanguages = [{ code: 'zh-CN', name: '简体中文' }];

export default function BattlePage({ navigate }: { navigate: (href: string) => void }) {
  const [draft, setDraft] = useState(emptyBattle);
  const [profile, setProfile] = useState<DirectProfile | null>();
  const [languages, setLanguages] = useState<LanguageOption[]>(defaultLanguages);
  const [girlPage, setGirlPage] = useState(1);
  const [beastPage, setBeastPage] = useState(1);
  const [scenarioPage, setScenarioPage] = useState(1);
  const [work, setWork] = useState<Work>();
  const [message, setMessage] = useState('');
  const [preview, setPreview] = useState('');
  const [stream, setStream] = useState('');
  const [waitNotice, setWaitNotice] = useState('');
  const [report, setReport] = useState<BattleReport>();
  const [reportEdition, setReportEdition] = useState(0);
  const [stopping, setStopping] = useState(false);
  const [pasteDirty, setPasteDirty] = useState(false);
  const [teamDirty, setTeamDirty] = useState(false);
  const active = useRef<AbortController | null>(null);
  const draftChanged = useRef(false);
  const unsavedReport = useRef(false);
  const controls = useRef<HTMLDivElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const readerRef = useRef<HTMLElement>(null);
  const beginScroll = useGeneratedResultAutoScroll(resultRef);
  const disabled = Boolean(work);
  const generating = work === 'generate';
  const issues = readiness(draft);
  const selected = (kind: Origin) => draft.roster.filter(item => item.source.kind === kind).map(item => item.source.id);

  useLeaveGuard(() => Boolean(active.current || draftChanged.current || unsavedReport.current || pasteDirty || teamDirty),
    '离开会停止当前生成，尚未保存的阵容、引导和战报将丢失。确定离开？');

  useEffect(() => {
    const lifecycle = new AbortController();
    const cancel = () => active.current?.abort();
    window.addEventListener('pagehide', cancel);
    void readProfile().then(result => {
      if (!lifecycle.signal.aborted) setProfile(result);
    }).catch(() => {
      if (!lifecycle.signal.aborted) { setProfile(null); setMessage('无法读取模型连接，请检查设置。'); }
    });
    void fetch('/languages.json', { signal: lifecycle.signal, credentials: 'omit', redirect: 'error' })
      .then(response => response.ok ? response.json() : [])
      .then(value => {
        if (!lifecycle.signal.aborted && Array.isArray(value) && value.some(item => item?.code === 'zh-CN')
          && value.every(item => typeof item?.name === 'string' && typeof item?.code === 'string')) setLanguages(value);
      }).catch(() => { /* 未读到内置目录时沿用默认中文。 */ });
    return () => {
      window.removeEventListener('pagehide', cancel);
      lifecycle.abort();
      cancel();
      active.current = null;
    };
  }, []);

  function change(patch: Partial<BattleDraft>) {
    draftChanged.current = true;
    setDraft(previous => ({ ...previous, ...patch }));
    setPreview('');
    setMessage('');
  }

  async function run(kind: Work, task: (signal: AbortSignal) => Promise<void>) {
    if (active.current) return false;
    const operation = new AbortController();
    active.current = operation;
    setWork(kind);
    setMessage('');
    try {
      await task(operation.signal);
      return true;
    } catch (cause) {
      if (active.current === operation && !operation.signal.aborted) {
        setMessage(cause instanceof Error ? cause.message : '操作未完成，请检查后重试。');
        controls.current?.scrollIntoView({ block: 'nearest' });
      }
      return false;
    } finally {
      if (active.current === operation) {
        active.current = null;
        setWork(undefined);
        setStopping(false);
      }
    }
  }

  async function select(kind: 'character' | 'scenario', origin: Origin, id: string) {
    if (active.current) return;
    if (kind === 'character' && selected(origin).includes(id)) {
      change({ roster: draft.roster.filter(item => item.source.kind !== origin || item.source.id !== id) });
      return;
    }
    if (kind === 'scenario' && draft.scenario?.source.kind === origin && draft.scenario.source.id === id) {
      change({ scenario: null });
      return;
    }
    await run('input', async signal => {
      const source = { kind: origin, id };
      let value: unknown;
      if (origin === 'preset') value = await readPreset(kind, id, signal);
      else {
        const record = await cardRepository.get(id);
        if (!record || record.deletedAt !== undefined || record.cardType !== kind) throw new Error('这张本机卡已不可用，请刷新卡库。');
        value = record.data;
      }
      signal.throwIfAborted();
      if (kind === 'scenario') {
        const scenario = readScenario(value, source);
        checkInputSize(draft.roster, scenario);
        change({ scenario });
      } else {
        const entries = await readFighters(value, source, draft.roster.length);
        signal.throwIfAborted();
        checkInputSize([...draft.roster, ...entries], draft.scenario);
        change({ roster: [...draft.roster, ...entries] });
      }
    });
  }

  async function importCharacters(load: (signal: AbortSignal) => Promise<Fighter[]>) {
    const imported = await run('input', async signal => {
      const entries = await load(signal);
      signal.throwIfAborted();
      checkInputSize([...draft.roster, ...entries], draft.scenario);
      change({ roster: [...draft.roster, ...entries] });
    });
    // 共源粘贴框仅在 Promise 成功时清空，导入失败必须保留原文。
    if (!imported) throw new Error('角色未导入。');
  }

  const canReplace = () => !unsavedReport.current || window.confirm('上一份战报尚未导出，确认用新内容替换？');
  async function start() {
    if (active.current || !profile || issues.length || !canReplace()) return;
    await run('generate', async signal => {
      setPreview('');
      setStream('');
      const notify = beginScroll(signal, signal);
      const next = await requestBattle(draft, profile, signal, tail => {
        setStream(tail);
        if (tail.trim()) notify();
      }, setWaitNotice);
      if (active.current?.signal !== signal) return;
      setStream('');
      setMessage(next.message && report && !next.report ? next.message + ' 下方保留上一份战报。' : next.message ?? '');
      if (next.report) {
        setReport(next.report);
        notify();
        unsavedReport.current = true;
        draftChanged.current = next.report.completion !== 'completed';
      }
    });
  }

  // 只有手动打开文件会递增版本。等阅读区挂载后再定位，生成过程仍遵循设备的滚动偏好。
  useLayoutEffect(() => {
    if (reportEdition > 0) readerRef.current?.scrollIntoView({ block: 'start' });
  }, [reportEdition]);

  function openReport(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = '';
    if (!file || active.current) return;
    void run('input', async signal => {
      const opened = await readReportFile(file);
      if (signal.aborted || !canReplace()) return;
      setReport(opened);
      setReportEdition(value => value + 1);
      unsavedReport.current = false;
    });
  }

  function togglePreview() {
    if (preview) { setPreview(''); return; }
    try { setPreview(battleMessages(draft).map(item => '[' + item.role + ']\n' + item.content).join('\n\n')); }
    catch (cause) { setMessage(cause instanceof Error ? cause.message : '无法生成预览。'); }
  }

  const profileLink = <Button disabled={disabled} onClick={() => navigate('/settings')}>模型设置</Button>;
  const presetIds = selected('preset');
  return <BattleLitePageView isGenerating={disabled} presetCountLabel={presetIds.length + ' 名'}
    combatantCountLabel={draft.roster.length + ' / ' + MAX_FIGHTERS} showScenario={draft.mode === 'scenario'}
    hasScenario={Boolean(draft.scenario)} materialCount={0} referenceItemCount={0}
    maxReferenceItems={ARENA_CANONICAL_CAPABILITIES.maxReferenceItemsSanity}
    copy={{ databaseTitle: '本机角色卡库', modeDescription: '普通对局不参与排名，也不会修改原卡。',
      storyOptionsDescription: '编写本场故事的要求，发出前可预览完整提示词。' }}
    slots={{
      header: <BattleLiteHeaderView badge="普通战斗" logo={<h1 className="text-2xl font-bold">魔法少女竞技场</h1>}
        description="选好角色与模式，用自己的模型生成战报。仅在点击并确认后直连供应商，不经过站点。"
        helper={profile ? <span>{profile.name} · {profile.model}</span> : profile === null ? <>请先配置模型连接。{profileLink}</> : '读取模型连接…'}>
        <label className="mt-4 block">
          <span className="input-label">打开本地战报（JSON、TXT 或 Markdown）</span>
          <input type="file" className="input-field" disabled={disabled} accept=".json,.txt,.md,application/json,text/plain,text/markdown"
            onChange={event => openReport(event.currentTarget)} />
        </label>
      </BattleLiteHeaderView>,
      rankingLinks: null, pageLinks: null,
      presets: <CharacterPresetPicker grouped={grouped} disabled={disabled} selectedFilenames={presetIds}
        maxSelected={MAX_FIGHTERS} selectedCountOverride={draft.roster.length}
        magicalGirlPage={girlPage} onMagicalGirlPageChange={setGirlPage} canshouPage={beastPage} onCanshouPageChange={setBeastPage}
        onToggle={item => void select('character', 'preset', item.filename)} />,
      database: <BattleLibrary kind="character" disabled={disabled} selected={selected('local')}
        onSelect={id => void select('character', 'local', id)} />,
      localImport: <ArenaRosterImportPanel disabled={disabled} limitReached={draft.roster.length >= MAX_FIGHTERS}
        onDirtyChange={setPasteDirty}
        onUpload={files => importCharacters(signal => readFighterFiles(Array.from(files), draft.roster.length, signal))}
        onPaste={text => importCharacters(() => readFighters(readBattleJson(text), { kind: 'file', id: crypto.randomUUID() }, draft.roster.length))} />,
      roster: <Roster draft={draft} disabled={disabled} onChange={change} onDirtyChange={setTeamDirty} />,
      mode: <BattleModeSelector value={draft.mode} onChange={mode => change({ mode })} disabled={disabled} />,
      scenario: <div className="space-y-3">
        {draft.scenario && <p role="status">当前情景 · {draft.scenario.title}</p>}
        <p className="text-sm">「蜉蝣BOSS战 v1」含本版无法安全读取的字段，已跳过。请选择其他预设或本机情景。</p>
        <ScenarioPresetGridPicker title="选择预设情景" presets={availableScenarios} disabled={disabled}
          currentPage={scenarioPage} onPageChange={setScenarioPage}
          selectedFilenames={draft.scenario?.source.kind === 'preset' ? [draft.scenario.source.id] : []}
          onToggle={item => void select('scenario', 'preset', item.filename)} />
        <BattleLibrary kind="scenario" disabled={disabled} selected={draft.scenario?.source.kind === 'local' ? [draft.scenario.source.id] : []}
          onSelect={id => void select('scenario', 'local', id)} />
      </div>,
      materials: null,
      storyOptions: <StoryOptionsPanel isGenerating={disabled} enableUserGuidance languages={languages}
        selectedLanguage={draft.language} onSelectedLanguageChange={language => change({ language })}
        userGuidance={draft.guidance} onUserGuidanceChange={guidance => change({ guidance })}
        storyLength={draft.length} onStoryLengthChange={length => change({ length })}
        customStoryLength={draft.customLength} onCustomStoryLengthChange={customLength => change({ customLength })}
        afterUserGuidance={<p className="mb-3 text-sm">{profile ? profile.name + ' · ' + profile.model : '未配置直连'} {profileLink}</p>} />,
      generationMode: null, community: null, storySession: null, homeLink: null, footer: null,
      actions: <div ref={controls} className="space-y-3">
        <p className="text-sm">直连将发送当前所选卡片的设定、自定义字段和引导。不会加入历史、问卷原答或酒馆原件，也不会结算排名。单次请求最多 1 MiB。</p>
        {issues.length > 0 && <p className="text-sm">{issues.join(' ')}</p>}
        {(pasteDirty || teamDirty) && <p className="text-sm">尚未应用的粘贴内容或分队名称不会进入战报请求。</p>}
        <Button disabled={disabled || !!issues.length} onClick={togglePreview} aria-expanded={!!preview}>
          {preview ? '收起提示词' : '预览发给模型的内容'}
        </Button>
        {preview && <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words text-xs">{preview}</pre>}
        {generating ? <Button className="w-full" variant="danger" disabled={stopping} onClick={() => {
          setStopping(true);
          active.current?.abort();
        }}>{stopping ? '正在停止…' : '停止生成'}</Button>
          : <Button variant="primary" className="w-full" disabled={!profile || disabled || !!issues.length} onClick={() => void start()}>
            生成普通战报
          </Button>}
        {work && <p role="status">{generating ? waitNotice || '正在生成战报…' : '正在处理文件和卡片…'}</p>}
        {message && <p role="alert">{message}</p>}
      </div>,
      result: <div ref={resultRef} className="scroll-mt-28">
        {generating && stream && <p className="battle-lite-panel mt-5 max-h-80 overflow-auto rounded-2xl p-4 whitespace-pre-wrap break-words">{stream}</p>}
        {report && !generating && <BattleReader key={reportEdition} ref={readerRef} report={report} disabled={disabled}
          onDownload={format => void run('export', async () => {
            await downloadReport(report, format);
            unsavedReport.current = false;
            setMessage('战报已保存。');
          })} />}
      </div>,
    }} />;
}
