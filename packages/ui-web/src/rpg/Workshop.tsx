import { useEffect, useRef, useState, type ComponentType } from 'react';
import { ArrowLeft, ArrowRight, BookOpen, Feather, KeyRound, PenLine, Sparkles, Square, WandSparkles } from 'lucide-react';
import { RpgSourceSchema, type RpgGrowth, type RpgStyle } from '@mahoshojo/contracts/rpg';
import {
  generatedCard, GROWTH, manualCard, MAX_CARDS, remember, reviewCard, sourceId, STYLES, STYLE_IDS, type Blueprint,
} from '@mahoshojo/domain/rpg';
import { CollapsibleSection } from '../creator/CollapsibleSection';
import type { RpgLibraryProps, RpgProvider, RpgSourcePanelProps } from './ports';
import { ImportPanels, OptionalSource, useCardRead } from './ImportPanels';
import { ExtraFields } from './ExtraFields';
import { Action, Feedback, Title, field, inset, muted, prose, sectionTitle } from './bits';
import { Portrait } from './picker';
import { errorMessage, type Apply, type Protection } from './useSession';

export function Workshop({ Library, SourcePanel, protection, target, library, apply, exit, onChoose, notifyBusy }: {
  Library: ComponentType<RpgLibraryProps>; SourcePanel: ComponentType<RpgSourcePanelProps>; protection: Protection; library: Blueprint[]; target: 'hero' | 'enemy';
  apply: Apply; exit: () => void; onChoose: (card: Blueprint) => void; notifyBusy: (busy: boolean) => void;
}) {
  const [name, setName] = useState('');
  const [text, setText] = useState('');
  const [custom, setCustom] = useState({ fields: [] as string[], recommendedCount: 0, revision: 0 });
  const [pasteDirty, setPasteDirty] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(true);
  const [settingsOpened, setSettingsOpened] = useState(false);
  const incoming = useCardRead();
  const [style, setStyle] = useState<RpgStyle>('weave');
  const [growth, setGrowth] = useState<RpgGrowth>('balanced');
  const [provider, setProvider] = useState<RpgProvider | null>(null);
  const [method, setMethod] = useState<'ai' | 'manual'>('ai');
  const [redesign, setRedesign] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const active = useRef<AbortController | null>(null);
  const review = useRef<HTMLDivElement>(null);
  const source = RpgSourceSchema.safeParse({ name, text });
  const key = source.success ? sourceId(source.data) : undefined;
  const current = key ? library.find((card) => card.id === key) : undefined;
  const legacyKey = !current && source.success ? sourceId(source.data, { version: 1 }) : undefined;
  const previous = legacyKey ? library.find((card) => card.id === legacyKey) : undefined;
  const existing = current ?? (redesign ? undefined : previous);
  const template = name.trim() ? manualCard({ name, text: text.trim() || name }, style, growth) : undefined;
  const chosen = method === 'manual' ? template : existing;
  const full = library.length >= MAX_CARDS && !library.some((card) => card.id === chosen?.id);
  const dirty = Boolean(pasteDirty || ((name || text) && !existing && !previous));

  useEffect(() => {
    protection.current.editing = dirty;
  }, [dirty, protection]);
  useEffect(() => {
    const guard = protection.current;
    return () => {
      active.current?.abort();
      active.current = null;
      guard.generating = false;
      guard.editing = false;
    };
  }, [protection]);

  function loadCard(data: unknown) {
    if (active.current || protection.current.writing) throw new Error('请等待当前操作完成。');
    const draft = reviewCard(data);
    edit();
    setName(draft.source.name);
    setText(draft.source.text);
    setCustom(prev => ({
      fields: draft.customFields, recommendedCount: draft.recommendedCount, revision: prev.revision + 1,
    }));
    setReviewOpen(true);
    const message = draft.source.text ? '已在本机提取角色资料，可以继续编辑。'
      : draft.customFields.length ? '发现自定义设定，请在下方选取要加入摘录的内容。'
      : '未找到可提取的设定，请填写摘录，或直接使用本地模板。';
    setNotice(message + (draft.truncated ? '资料较长，已截取部分内容。请检查能力、限制和代价是否完整。' : ''));
    if (review.current && review.current.getBoundingClientRect().top > window.innerHeight * 0.75) {
      review.current.scrollIntoView?.({ block: 'start' });
    }
  }

  async function generate() {
    if (active.current || protection.current.writing || protection.current.unsaved || !source.success || !provider || provider.unavailable || existing || full) return;
    const controller = new AbortController();
    active.current = controller;
    incoming.cancel();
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
      if (card.id === previous?.id) {
        setRedesign(false);
        setError('本次仅返回旧版方案，已保留原方案。请求可能产生费用，不会自动重试。');
        return;
      }
      apply((world) => remember(world, card));
      setNotice(card.id === legacyKey ? '这次生成仅返回了旧版方案，没有阶段配点和组合招式。'
        : '已提炼成长方案。请对照出处检查技能和代价。');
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
    incoming.cancel();
    setRedesign(false);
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
      <div className="min-w-0 space-y-4">
        <ImportPanels Library={Library} busy={busy} incoming={incoming} onSelectCard={loadCard} onDirtyChange={setPasteDirty} />
        <div ref={review} className="scroll-mt-20">
          <CollapsibleSection title={sectionTitle(PenLine, '检查或填写资料')} open={reviewOpen} onOpenChange={setReviewOpen} keepMounted
            description={<span className="[overflow-wrap:anywhere]">
              {name.trim() || '可直接填写角色名和设定'} · 摘录 {text.length} / 6000
              {custom.fields.length > 0 && ' · 自定义设定 ' + custom.fields.length + ' 条'}
            </span>}
            contentClassName="space-y-3">
            <p className={prose}>保留能力的限制、代价和已失去的部分，删去不愿发送的信息。</p>
            <label className="block text-sm font-medium">角色名
              <input aria-label="角色名" className={field + ' mt-1'} maxLength={60} value={name} disabled={busy}
                onChange={(e) => { edit(); setName(e.target.value); }} />
            </label>
            <label className="block text-sm font-medium">设定摘录 · {text.length} / 6000
              <textarea aria-label="设定摘录" rows={9} maxLength={6000} className={field + ' mt-1'} value={text} disabled={busy}
                onChange={(e) => { edit(); setText(e.target.value); }} />
            </label>
            {notice && <Feedback>{notice}</Feedback>}
            <ExtraFields key={custom.revision} fields={custom.fields} recommendedCount={custom.recommendedCount}
              text={text} disabled={busy} onChange={value => { edit(); setText(value); }} />
          </CollapsibleSection>
        </div>
      </div>
      <div className="min-w-0 space-y-4">
        <CollapsibleSection title={sectionTitle(KeyRound, '模型与凭据')} descriptionClassName="[overflow-wrap:anywhere]" description={provider?.label ?? '仅 AI 提炼需要模型'}
          defaultOpen={false} keepMounted disabled={busy} onOpenChange={open => { if (open) setSettingsOpened(true); }}>
          <OptionalSource label="模型设置">
            <fieldset className="min-w-0" disabled={busy}>
              <SourcePanel onProvider={setProvider} showAvailability={settingsOpened} />
            </fieldset>
          </OptionalSource>
        </CollapsibleSection>
        <CollapsibleSection title={sectionTitle(Sparkles, '成长方案')} keepMounted disabled={busy} contentClassName="space-y-4">
          <div className="flex flex-wrap gap-2">
            <Action icon={WandSparkles} disabled={busy} selected={method === 'ai'} onClick={() => setMethod('ai')}>AI 提炼</Action>
            <Action icon={Feather} disabled={busy} selected={method === 'manual'} onClick={() => setMethod('manual')}>本地模板</Action>
          </div>
          {method === 'ai' && previous && <div className={inset + ' space-y-2'}>
            <p className={prose}>本机已有旧版方案，直接复用无需再次调用模型。也可另行提炼阶段配点和组合招式，旧方案仍会保留。</p>
            <Action icon={WandSparkles} disabled={busy} onClick={() => { setError(''); setRedesign(!redesign); }}>
              {redesign ? '返回旧版方案' : '查看新版提炼选项'}
            </Action>
          </div>}
          {method === 'ai' ? existing ?
            current && <Feedback>这份资料的方案已保存在本机。下次可直接复用，无需再次调用模型。</Feedback> :
            <>
              <div className={inset + ' space-y-2'}>
                <strong className="text-sm [overflow-wrap:anywhere]">接收方 · {provider?.label ?? '正在读取模型设置'}</strong>
                <p className={prose}>
                  AI 会根据设定设计攻守成长与招式组合。点击下方按钮才会发送角色资料，内容限于角色名和设定摘录。其余自定义设定仅在本机显示。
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
          {chosen && <Portrait card={chosen}>
            <Action icon={ArrowRight} main className="w-full" disabled={busy || full} onClick={() => onChoose(chosen)}>
              {target === 'hero' ? '使用方案并开始初战' : '选为对手'}
            </Action>
          </Portrait>}
        </CollapsibleSection>
      </div>
    </div>
  </div>;
}
