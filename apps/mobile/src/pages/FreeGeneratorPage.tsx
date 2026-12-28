import { useEffect, useRef, useState } from 'react';
import { Download, FolderOpen, Save, Settings, Square } from 'lucide-react';
import { isFreeStreamSchemaId, type FreeSchemaId } from '@mahoshojo/ai-core/free-generation';
import { Button } from '@mahoshojo/ui-web/card-library';
import {
  GenerationModeSwitcher, JsonSizeIndicator, useGeneratedResultAutoScroll, type GenerationMode,
} from '@mahoshojo/ui-web/details-controls';
import {
  FREE_SCHEMA_OPTIONS, FreeAttachmentPanel, FreeFormSections, FreeJsonResult, FreeLanguageField, FreePageLayout,
  FreePromptField, FreeResultActions, FreeResultPanel, FreeSchemaFields, freeSchemaOptionsForMode,
  toPromptAttachments, useFreeAttachments,
} from '@mahoshojo/ui-web/free';
import { generationSubmitClassName } from '@mahoshojo/ui-web/generation-actions';
import { DENY_EXTERNAL_MEDIA, MarkdownBlock } from '@mahoshojo/ui-web/markdown';

import languages from '../../../../content/languages.json';
import { MAX_CARD_BYTES } from '../platform/archive';
import { MobileError } from '../platform/bridge';
import { describeDirectError, readProfile, type DirectProfile } from '../platform/direct';
import { download } from '../platform/files';
import { useLeaveGuard } from '../platform/navigation';
import { exportFreeResult, generateFree, saveFreeResult, type FreeResult } from './free/generation';

type Operation = 'generating' | 'stopping' | 'saving' | 'exporting' | 'raw';
type Props = { navigate: (href: string) => void };

function ResultPreview({ result }: { result: FreeResult }) {
  const data = result.record.data;
  const content = data && typeof data === 'object' && !Array.isArray(data) && data.content;
  if (typeof content !== 'string') return <FreeJsonResult data={data} />;
  return (
    <>
      <div className="max-h-[55vh] overflow-auto [overflow-wrap:anywhere]">
        <MarkdownBlock content={content.slice(0, 50000)} variant="light" mode="article" externalMediaPolicy={DENY_EXTERNAL_MEDIA}
          renderInternalLink={({ children }) => children} renderExternalLink={({ children }) => children} />
      </div>
      {content.length > 50000 && <p className="text-xs text-gray-600">长文仅预览开头，保存和导出会保留全文。</p>}
      <details className="mt-3">
        <summary className="cursor-pointer py-2 text-sm">查看完整 JSON</summary>
        <FreeJsonResult data={data} />
      </details>
    </>
  );
}

export default function FreeGeneratorPage({ navigate }: Props) {
  const [schema, setSchema] = useState<FreeSchemaId>('general');
  const [mode, setMode] = useState<GenerationMode>('non-stream');
  const [language, setLanguage] = useState('zh-CN');
  const [showLanguage, setShowLanguage] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [prompt, setPrompt] = useState('');
  const attachments = useFreeAttachments();
  const [profile, setProfile] = useState<DirectProfile | null>();
  const [result, setResult] = useState<FreeResult | null>(null);
  const [saved, setSaved] = useState(false);
  const [exported, setExported] = useState(false);
  const [raw, setRaw] = useState('');
  const [waitNotice, setWaitNotice] = useState('');
  const [notice, setNotice] = useState('');
  const [failure, setFailure] = useState('');
  const [operation, setOperation] = useState<Operation | null>(null);
  const active = useRef<AbortController | null>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const beginScroll = useGeneratedResultAutoScroll(resultRef);

  const busy = operation !== null;
  const generating = operation === 'generating' || operation === 'stopping';
  const unsaved = !!result && !saved && !exported;
  useLeaveGuard(() => !!active.current || unsaved || !!raw || !!prompt.trim() || !!attachments.items.length || attachments.isReading,
    '离开会停止正在进行的生成，并清除本页输入、参考附件和未保存的结果。已发送的请求仍可能计费。确定离开？');

  useEffect(() => {
    let current = true;
    void readProfile().then(value => {
      if (current) setProfile(value);
    }).catch(error => {
      if (current) {
        setFailure(error instanceof MobileError ? error.message : '无法读取模型连接，请检查设置。');
        setProfile(null);
      }
    });
    const stop = () => active.current?.abort();
    window.addEventListener('pagehide', stop);
    return () => {
      current = false;
      window.removeEventListener('pagehide', stop);
      stop();
      active.current = null;
    };
  }, []);

  async function generate() {
    if (active.current || !profile || attachments.isReading || !prompt.trim()) return;
    if ((unsaved || raw) && !window.confirm('再次生成会替换未保存的内容。确定继续？')) return;
    const controller = new AbortController();
    active.current = controller;
    const notify = beginScroll(controller, controller.signal);
    setOperation('generating');
    setRaw('');
    setFailure('');
    setNotice('');
    let received = '';
    try {
      const output = await generateFree(
        { schema, mode, language, prompt, attachments: toPromptAttachments(attachments.items) },
        profile, controller.signal, text => {
          received = text;
          if (mode === 'stream' && active.current === controller) {
            setRaw(text);
            notify();
          }
        }, setWaitNotice,
      );
      if (active.current !== controller || controller.signal.aborted) return;
      setResult(output);
      setSaved(false);
      setExported(false);
      setRaw('');
      setNotice('生成完成，请预览后选择保存或导出。');
      notify();
    } catch (error) {
      if (active.current !== controller) return;
      setRaw(received || raw);
      setFailure(describeDirectError(error));
    } finally {
      if (active.current === controller) {
        active.current = null;
        setOperation(null);
      }
    }
  }

  async function store(action: 'saving' | 'exporting' | 'raw') {
    if (active.current || (action === 'raw' ? !raw : !result)) return;
    const controller = new AbortController();
    active.current = controller;
    setOperation(action);
    setFailure('');
    setNotice('');
    try {
      if (action === 'raw') {
        await download('free-output.txt', raw, 'text/plain');
        setNotice('已导出收到的原文。');
      } else if (result && action === 'saving') {
        setNotice(await saveFreeResult(result));
        setSaved(true);
      } else if (result) {
        await exportFreeResult(result);
        setNotice('已导出 JSON 文件。');
        setExported(true);
      }
    } catch (error) {
      setFailure(error instanceof MobileError ? error.message : '未能确认保存结果，请先检查本地库或文件。');
    } finally {
      if (active.current === controller) {
        active.current = null;
        setOperation(null);
      }
    }
  }

  const cancel = () => {
    if (operation !== 'generating') return;
    setOperation('stopping');
    active.current?.abort();
  };

  const feedback = <>
    {operation === 'generating' && waitNotice && <p role="status" className="text-sm">{waitNotice}</p>}
    {failure && <p role="alert" className="error-message">{failure}</p>}
    {notice && <p role="status" className="text-sm text-(--app-text-muted)">{notice}</p>}
  </>;

  return <FreePageLayout
    controls={<FreeFormSections
      schema={<FreeSchemaFields schemaId={schema} options={freeSchemaOptionsForMode(mode)} onChange={setSchema}
        showFieldGuide={showGuide} onToggleFieldGuide={() => setShowGuide(!showGuide)} disabled={busy} />}
      prompt={<FreePromptField value={prompt} onChange={setPrompt} disabled={busy}
        hint="提示词、参考附件和格式说明合计最多 1 MiB。离开本页后不会保留输入。"
        actions={<Button size="sm" disabled={busy || !prompt} onClick={() => setPrompt('')}>清空提示词</Button>} />}
      attachments={<FreeAttachmentPanel state={attachments} disabled={busy} />}
      mode={<GenerationModeSwitcher value={mode} disabled={busy} onChange={setMode}
        disabledReasons={isFreeStreamSchemaId(schema) ? undefined : { stream: '仅通用角色和通用情景可逐段预览。' }}
        optionDescriptions={{ stream: '逐段显示 Markdown 正文。', 'non-stream': '接收完成后，在本机解析并校验 JSON。' }}
        helper="两种方式都使用同一个直连接口，每次生成只发送一次请求。" />}
      language={<FreeLanguageField value={language} languages={languages} expanded={showLanguage}
        onToggle={() => setShowLanguage(!showLanguage)} onChange={setLanguage} disabled={busy} />}
      provider={<div className="space-y-2 text-sm">
        <h2 className="font-medium">模型直连</h2>
        {profile ? <>
          <p className="break-all">{profile.name} · {profile.model}</p>
          <p className="break-all text-xs text-gray-600">{profile.baseUrl}</p>
          <p>确认后将提示词和已选的 {attachments.items.length} 个附件发送给此服务商，可能产生费用。</p>
        </> : <p>{profile === undefined ? '正在检查本机设置…' : '请先在设置中添加模型连接。'}</p>}
        <Button disabled={busy} onClick={() => navigate('/settings')}><Settings size={16} aria-hidden />连接设置</Button>
      </div>}
      actions={<div className="space-y-2">
        <button type="button" className={generationSubmitClassName} disabled={busy || !profile || !prompt.trim() || attachments.isReading}
          onClick={() => void generate()}>{generating ? '正在生成…' : result || raw ? '重新生成' : '生成数据卡'}</button>
        {generating && <Button disabled={operation === 'stopping'} onClick={cancel}>
          <Square size={15} aria-hidden />{operation === 'stopping' ? '正在停止…' : '取消生成'}
        </Button>}
      </div>}
      tokens={null}
      feedback={!raw && !result && feedback}
      navigation={<Button disabled={busy} onClick={() => navigate('/local-library')}><FolderOpen size={16} aria-hidden />打开本地库</Button>}
    />}
    result={(result || raw) && <div ref={resultRef} className="space-y-4 [overflow-wrap:anywhere]">
      {feedback}
      {raw && <FreeResultPanel title={generating ? '已收到的正文' : '未生成卡片的原文'}>
        <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-all text-sm">{raw.slice(-16000)}</pre>
        {raw.length > 16000 && <p className="text-xs">仅显示最后 16,000 个字符。</p>}
        {!generating && <Button disabled={busy} onClick={() => void store('raw')}>导出收到的原文</Button>}
      </FreeResultPanel>}
      {result && !generating && <FreeResultPanel title={result.record.title} label="生成结果">
        <p className="mb-3 text-center text-sm text-gray-600">
          {raw && '上次完成的卡片 · '}{FREE_SCHEMA_OPTIONS.find(item => item.id === result.schema)?.label} · 未签名
        </p>
        <ResultPreview result={result} />
        <div className="mt-4">
          <FreeResultActions sizeIndicator={<JsonSizeIndicator estimatedBytes={result.byteLength} maxBytes={MAX_CARD_BYTES}
            hintText="包含记录信息的本地卡片大小" warningText="接近或超过本机单卡 1 MiB 上限，可导出 JSON 保留原件。" />}>
            <Button variant="primary" disabled={busy || saved || result.byteLength > MAX_CARD_BYTES} onClick={() => void store('saving')}>
              <Save size={16} aria-hidden />{saved ? '本地库已保存' : operation === 'saving' ? '正在保存…' : '保存到本地卡库'}
            </Button>
            <Button disabled={busy} onClick={() => void store('exporting')}>
              <Download size={16} aria-hidden />{operation === 'exporting' ? '正在导出…' : '导出 JSON'}
            </Button>
          </FreeResultActions>
        </div>
      </FreeResultPanel>}
    </div>}
  />;
}
