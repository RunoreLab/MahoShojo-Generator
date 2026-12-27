import { useId, useMemo, useRef, useState } from 'react';
import {
  convertTavernToCanshouCard, convertTavernToGeneralCard, convertTavernToGeneralScenarioCard,
  convertTavernToMagicalGirlCard, isLikelyTavernCard, normalizeTavernCard, type TavernCardCandidate, type TavernPlaceholderPreference,
} from '@mahoshojo/domain/tavern-card';
import { saveImportedUnsignedCard } from '@mahoshojo/local-library/imported-unsigned-card';
import {
  getTavernProjectionCardType, getTavernProjectionTitle, readTavernFile, renderTavernDefaultBase,
  TavernCandidateSelector, TavernCardPreview, TavernFileInput, TavernHeroBanner, TavernLocalExportPanel,
  TavernLocalProjection, TavernLocalSources, TavernOriginalExport, TavernPlaceholderFields, TavernTabPanels,
  TavernTabs, TavernTemplateSelector, useTavernPlaceholderPreference, useTavernSourceSelection,
  type TavernExportFilePort, type TavernInputFile, type TavernProjection, type TavernTab,
} from '@mahoshojo/ui-web/tavern';
import { CardTextPreview } from './CardTextPreview';
import { cardRepository } from '../../platform/cards';
import { useLeaveGuard } from '../../platform/navigation';
import { checkExportSize, type CreativePageProps } from './ports';

const templates = ['general', 'general-scenario', 'magical-girl', 'canshou'] as const;
type Template = typeof templates[number];

export function projectTavernCard(candidate: TavernCardCandidate, template: Template, preference: TavernPlaceholderPreference) {
  switch (template) {
    case 'general': return convertTavernToGeneralCard(candidate, preference);
    case 'general-scenario': return convertTavernToGeneralScenarioCard(candidate, preference);
    case 'magical-girl': return convertTavernToMagicalGirlCard(candidate, preference);
    case 'canshou': return convertTavernToCanshouCard(candidate, preference);
  }
}

function getDefaultBase() {
  return renderTavernDefaultBase(async () => {
    const response = await fetch('/logo.svg', { credentials: 'omit', redirect: 'error' });
    if (!response.ok) throw new Error('默认底图不可用。');
    return response.text();
  });
}

export default function TavernPage({ downloadBytes }: CreativePageProps) {
  const idPrefix = useId();
  const selection = useTavernSourceSelection();
  const { preference, setPreference, isHydrated } = useTavernPlaceholderPreference();
  const [tab, setTab] = useState<TavernTab>('import');
  const [source, setSource] = useState<Awaited<ReturnType<typeof readTavernFile>>>();
  const [index, setIndex] = useState(0);
  const [template, setTemplate] = useState<Template>('general');
  const [error, setError] = useState('');
  const lock = useRef(false);
  const exportEdited = useRef(false);
  const [working, setWorking] = useState(false);
  const [exporting, setExporting] = useState(false);
  const busy = working || exporting;
  useLeaveGuard(() => lock.current || exporting || exportEdited.current, '酒馆导出设置只保留在本页，请先确认操作完成、文件已保存。确定离开？');

  async function run<T>(task: () => Promise<T>) {
    if (lock.current) throw new Error('请等待当前操作完成。');
    lock.current = true;
    setWorking(true);
    try { return await task(); }
    finally { lock.current = false; setWorking(false); }
  }

  async function read(file: TavernInputFile | null) {
    if (!file || lock.current || exporting) return;
    const token = selection.begin();
    setError('');
    try {
      const next = await run(() => readTavernFile(file));
      if (!selection.isCurrent(token)) return;
      setIndex(next.parsed.candidates.indexOf(next.parsed.selected));
      setSource(next);
    } catch (cause) {
      if (selection.isCurrent(token)) setError(cause instanceof Error ? cause.message : '读取失败，请检查文件格式。');
    }
  }

  const candidate = source?.parsed.candidates[index];
  const normalized = useMemo(() => candidate && normalizeTavernCard(candidate).normalized, [candidate]);
  const conversion = useMemo(() => {
    if (!candidate) return {};
    try { return { data: projectTavernCard(candidate, template, preference) }; }
    catch (cause) { return { error: cause instanceof Error ? cause.message : '转换失败，仍可导出原件。' }; }
  }, [candidate, template, preference]);

  const save = (data: TavernProjection) => run(() => saveImportedUnsignedCard(
    cardRepository, data, getTavernProjectionTitle(data), getTavernProjectionCardType(data),
  ));
  const exportFile: TavernExportFilePort = ({ name, bytes, mimeType }) => run(async () => {
    checkExportSize(bytes.byteLength);
    await downloadBytes(name, bytes, mimeType);
    // 原始数据 JSON 不包含编辑后的导出设置，另存它不能解除离开保护。
    if (tab === 'export' && (mimeType === 'image/png' || isLikelyTavernCard(JSON.parse(new TextDecoder().decode(bytes))))) {
      exportEdited.current = false;
    }
  });

  return <div className="magic-background-white"><div className="container"><div className="card !p-0">
    <TavernHeroBanner title="酒馆生态" subtitle="在本地转换 SillyTavern 角色卡与数据卡，支持 PNG 和 JSON。"
      actions={<TavernTabs idPrefix={idPrefix} tab={tab} disabled={busy} onChange={setTab} />} />
    <div className="space-y-3 p-4">
      <p className="text-center text-xs">离线转换。单卡入库最多 1 MiB，文件导出最多 8 MiB。大图可改用 JSON 导出。</p>
      <TavernTabPanels idPrefix={idPrefix} tab={tab}
        exportPanel={<div onChangeCapture={() => { exportEdited.current = true; }}>
          <TavernLocalExportPanel repository={cardRepository} getDefaultBase={getDefaultBase}
            disabled={working} exportFile={exportFile} onBusyChange={setExporting} />
        </div>}
        importPanel={<div className="space-y-4 break-words">
          <TavernLocalSources selection={selection} repository={cardRepository} disabled={busy} onSource={file => void read(file)} />
          <TavernFileInput disabled={busy} onFileSelected={file => void read(file)} />
          {error && <p role="alert">{error}{source && ' 下方仍是上一次成功载入的卡片。'}</p>}
          {source && candidate && normalized && <>
            <TavernCandidateSelector candidates={source.parsed.candidates} selectedIndex={index} onSelect={setIndex} disabled={busy} />
            <TavernTemplateSelector templates={templates} value={template} onChange={setTemplate} disabled={busy} />
            <TavernPlaceholderFields preference={preference} name={normalized.name} onChange={setPreference} disabled={busy || !isHydrated} />
            {conversion.error && <p role="alert">{conversion.error}</p>}
            {conversion.data && <CardTextPreview title={getTavernProjectionTitle(conversion.data)} data={conversion.data} />}
            {conversion.data && <TavernLocalProjection data={conversion.data} saveCard={save}
              exportFile={exportFile} disabled={busy || !isHydrated} />}
            <TavernCardPreview normalized={normalized} warnings={source.parsed.meta.warnings} />
            <TavernOriginalExport candidate={candidate} basePngBytes={source.basePngBytes} exportFile={exportFile} disabled={busy} />
          </>}
        </div>} />
    </div>
  </div></div></div>;
}
