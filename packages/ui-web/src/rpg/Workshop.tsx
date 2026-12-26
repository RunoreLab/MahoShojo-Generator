import { Component, Suspense, useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, BookOpen, Feather, FileJson, PenLine, Sparkles, Square, WandSparkles } from 'lucide-react';
import { RpgSourceSchema, type RpgGrowth, type RpgStyle } from '@mahoshojo/contracts/rpg';
import {
  generatedCard, GROWTH, manualCard, MAX_CARDS, remember, reviewCard, sourceId, STYLES, STYLE_IDS, type Blueprint,
} from '@mahoshojo/domain/rpg';
import type { RpgProvider, RpgSourcePanelProps } from './ports';
import { Action, Feedback, Title, field, inset, muted, panel, prose, summary } from './bits';
import { Portrait } from './picker';
import { errorMessage, type Apply, type Protection } from './useSession';

class OptionalSource extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) return <Feedback error>卡库或模型设置暂时无法加载。仍可从文件或手写资料创建本地模板。</Feedback>;
    return <Suspense fallback={<p className={muted}>正在加载卡库和模型设置…</p>}>{this.props.children}</Suspense>;
  }
}

export function Workshop({ SourcePanel, protection, target, library, apply, exit, onChoose, notifyBusy }: {
  SourcePanel: ComponentType<RpgSourcePanelProps>; protection: Protection; library: Blueprint[]; target: 'hero' | 'enemy';
  apply: Apply; exit: () => void; onChoose: (card: Blueprint) => void; notifyBusy: (busy: boolean) => void;
}) {
  const [name, setName] = useState('');
  const [text, setText] = useState('');
  const [json, setJson] = useState('');
  const [style, setStyle] = useState<RpgStyle>('weave');
  const [growth, setGrowth] = useState<RpgGrowth>('balanced');
  const [provider, setProvider] = useState<RpgProvider | null>(null);
  const [method, setMethod] = useState<'ai' | 'manual'>('ai');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const active = useRef<AbortController | null>(null);
  const fileToken = useRef(0);
  const source = RpgSourceSchema.safeParse({ name, text });
  const key = source.success ? sourceId(source.data) : undefined;
  const existing = key ? library.find((card) => card.id === key) : undefined;
  const template = name.trim() ? manualCard({ name, text: text.trim() || name }, style, growth) : undefined;
  const chosen = method === 'manual' ? template : existing;
  const full = library.length >= MAX_CARDS && !library.some((card) => card.id === chosen?.id);
  const dirty = Boolean(json || ((name || text) && !existing));

  useEffect(() => {
    protection.current.editing = dirty;
  }, [dirty, protection]);
  useEffect(() => {
    const guard = protection.current;
    const files = fileToken;
    return () => {
      files.current++;
      active.current?.abort();
      active.current = null;
      guard.generating = false;
      guard.editing = false;
    };
  }, [protection]);

  function loadCard(data: unknown) {
    if (active.current || protection.current.writing) return;
    fileToken.current++;
    try {
      const draft = reviewCard(data);
      setName(draft.source.name);
      setText(draft.source.text);
      setJson('');
      setError('');
      setNotice(draft.truncated ? '资料较长，已截取部分内容。请检查能力、限制和代价是否完整。' : '已在本机提取角色资料，可以继续编辑。');
    } catch (e) { setError(errorMessage(e, '无法读取该角色卡。')); }
  }

  function parseJson(raw: string) {
    if (raw.length > 2 * 1024 * 1024) { setError('角色卡过大，请改用下方的名字和设定摘录。'); return; }
    try { loadCard(JSON.parse(raw)); }
    catch { setError('无法解析角色卡，请检查 JSON 格式。'); }
  }

  async function readFile(file?: File) {
    if (!file || active.current) return;
    if (file.size > 2 * 1024 * 1024) { setError('角色卡超过 2 MiB，请改用名字和设定摘录。'); return; }
    const token = ++fileToken.current;
    try {
      const raw = await file.text();
      if (fileToken.current === token) parseJson(raw);
    } catch { if (fileToken.current === token) setError('读取文件失败，请改为粘贴角色卡。'); }
  }

  async function generate() {
    if (active.current || protection.current.writing || protection.current.unsaved || !source.success || !provider || provider.unavailable || existing || full) return;
    const controller = new AbortController();
    active.current = controller;
    fileToken.current++;
    protection.current.generating = true;
    setBusy(true);
    notifyBusy(true);
    setError('');
    setNotice('');
    try {
      const value = await provider.generate(source.data, controller.signal);
      if (active.current !== controller) return;
      controller.signal.throwIfAborted();
      const card = generatedCard(source.data, value);
      apply((world) => remember(world, card));
      setNotice('已提炼成长方案。请对照出处检查技能和代价。');
    } catch (e) {
      if (active.current !== controller) return;
      setError(controller.signal.aborted ? '已停止等待。请求可能已经发出，再次生成可能重复计费。'
        : errorMessage(e, '生成未完成。') + ' 不会自动重试，请确认结果和费用后再决定是否继续。');
    } finally {
      if (active.current === controller) {
        active.current = null;
        protection.current.generating = false;
        setBusy(false);
        notifyBusy(false);
      }
    }
  }

  function edit() {
    fileToken.current++;
    setError('');
    setNotice('');
  }

  return <div className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Title icon={BookOpen}>{target === 'hero' ? '导入历练角色' : '导入挑战对手'}</Title>
      <Action icon={ArrowLeft} disabled={busy} onClick={() => {
        if (!dirty || window.confirm('返回将放弃尚未保存的摘录，是否继续？')) exit();
      }}>返回选择</Action>
    </div>
    <div className="grid items-start gap-4 lg:grid-cols-2">
      <section className={panel + ' space-y-4'}>
        <OptionalSource><SourcePanel onSelectCard={loadCard} onProvider={setProvider} busy={busy} /></OptionalSource>
        <details>
          <summary className={summary}>粘贴或打开角色卡 JSON</summary>
          <div className="space-y-2">
            <label className="block text-sm">从本机读取角色卡
              <input aria-label="从本机读取角色卡" className={field + ' mt-1'} type="file" accept=".json,application/json" disabled={busy}
                onChange={(e) => { void readFile(e.target.files?.[0]); e.target.value = ''; }} />
            </label>
            <label className="block text-sm">粘贴角色卡 JSON
              <textarea aria-label="粘贴角色卡 JSON" className={field + ' mt-1'} rows={4} value={json} disabled={busy} maxLength={2097152}
                onChange={(e) => { edit(); setJson(e.target.value); }} />
            </label>
            <Action icon={FileJson} disabled={busy || !json.trim()} onClick={() => parseJson(json)}>提取名字与设定</Action>
          </div>
        </details>
        <Title icon={PenLine}>检查或填写资料</Title>
        <p className={prose}>也可以直接填写名字和自然语言设定。保留能力的限制、代价和已失去的部分，删去不愿发送的信息。</p>
        <label className="block text-sm font-medium">角色名
          <input aria-label="角色名" className={field + ' mt-1'} maxLength={60} value={name} disabled={busy}
            onChange={(e) => { edit(); setName(e.target.value); }} />
        </label>
        <label className="block text-sm font-medium">设定摘录 · {text.length} / 6000
          <textarea aria-label="设定摘录" rows={9} maxLength={6000} className={field + ' mt-1'} value={text} disabled={busy}
            onChange={(e) => { edit(); setText(e.target.value); }} />
        </label>
        {notice && <Feedback>{notice}</Feedback>}
      </section>
      <div className="min-w-0 space-y-4">
        <section className={panel + ' space-y-4'}>
          <div className="flex flex-wrap gap-2">
            <Action icon={WandSparkles} disabled={busy} selected={method === 'ai'} onClick={() => setMethod('ai')}>AI 提炼</Action>
            <Action icon={Feather} disabled={busy} selected={method === 'manual'} onClick={() => setMethod('manual')}>本地模板</Action>
          </div>
          {method === 'ai' ? existing ?
            <Feedback>本机已有相同资料的方案，直接复用，不消耗模型额度。</Feedback> :
            <>
              <div className={inset + ' space-y-2'}>
                <strong className="text-sm">接收方 · {provider?.label ?? '正在读取模型设置'}</strong>
                <p className={prose}>
                  点击下方按钮才会发送角色名和摘录。
                  {provider && (provider.hosted
                    ? '经项目服务生成时，站方还可能使用 AI 审核这份资料。'
                    : '桌面端将资料直接交给所选服务，不经过项目服务器。')}
                  生成可能消耗额度，自备模型按供应商规则计费。确认后方案保存在本机，玩家和对手都能用。
                </p>
                {provider?.unavailable && !busy && <p className={muted}>{provider.unavailable}</p>}
              </div>
              {busy ? <>
                <p className={muted} role="status">正在核对能力和成长路线，请勿重复生成…</p>
                <Action icon={Square} onClick={() => active.current?.abort()}>停止等待</Action>
              </> : <Action main icon={Sparkles} className="w-full" onClick={() => void generate()}
                disabled={!source.success || !provider || Boolean(provider.unavailable) || full}>发送摘录并生成一次</Action>}
            </> : <>
              <p className={prose}>只需名字。选一种战斗风格和成长倾向，搭配本地训练招式，全程无需模型。</p>
              <label className="block text-sm">战斗风格
                <select aria-label="战斗风格" className={field + ' mt-1'} value={style} onChange={(e) => setStyle(e.target.value as RpgStyle)}>
                  {STYLE_IDS.map((key) => <option key={key} value={key}>{STYLES[key].name} · {STYLES[key].skill}</option>)}
                </select>
              </label>
              <label className="block text-sm">成长倾向
                <select aria-label="成长倾向" className={field + ' mt-1'} value={growth} onChange={(e) => setGrowth(e.target.value as RpgGrowth)}>
                  {(Object.keys(GROWTH) as RpgGrowth[]).map((key) => <option key={key} value={key}>{GROWTH[key]}</option>)}
                </select>
              </label>
            </>}
          {full && <Feedback error>本机方案已满，请先在存档中整理。</Feedback>}
          {error && <Feedback error>{error}</Feedback>}
        </section>
        {chosen && <Portrait card={chosen}>
          <Action icon={ArrowRight} main className="w-full" disabled={busy || full} onClick={() => onChoose(chosen)}>
            {target === 'hero' ? '使用方案并开始初战' : '选为对手'}
          </Action>
        </Portrait>}
      </div>
    </div>
  </div>;
}
