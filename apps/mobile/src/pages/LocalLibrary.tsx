import { useEffect, useMemo, useRef, useState } from 'react';
import { FileJson, Library } from 'lucide-react';
import type { LocalCardRecordV1 } from '@mahoshojo/local-library/record';
import { Button } from '@mahoshojo/ui-web/card-library';
import { LocalArchivePanel, useLocalArchiveView } from '@mahoshojo/ui-web/local-archive';
import {
  LOCAL_CARD_TYPE_LABELS, LocalCardsPanel, previewLocalCardData, useLocalCardsController,
} from '@mahoshojo/ui-web/local-cards';

import {
  createMobileArchiveHost, describeLibraryError, inspectJsonCard, MAX_CARD_BYTES, readLibraryFile, STALE_IMPORT,
  type BackupProgress,
} from '../platform/archive';
import { cardRepository } from '../platform/cards';
import { MAX_FILE_BYTES } from '../platform/files';
import { useLeaveGuard } from '../platform/navigation';

const cardsHost = { store: cardRepository, describeError: describeLibraryError };

async function pickFile(kind: 'zip' | 'json') {
  const input = document.createElement('input');
  input.type = 'file';
  input.hidden = true;
  input.accept = kind === 'zip' ? '.zip,application/zip' : '.json,application/json';
  document.body.appendChild(input);
  let timer: number | undefined;
  let onFocus: () => void = () => {};
  try {
    const file = await new Promise<File | null>(resolve => {
      const finish = () => resolve(input.files?.[0] ?? null);
      input.addEventListener('change', finish, { once: true });
      input.addEventListener('cancel', () => resolve(null), { once: true });
      // 较旧 WebView 取消选取不触发 cancel。等选择器返回后再检查，给 change 留出处理时间。
      onFocus = () => { timer = window.setTimeout(finish, 700); };
      window.addEventListener('focus', onFocus, { once: true });
      input.click();
    });
    return file && await readLibraryFile(file, kind === 'zip' ? MAX_FILE_BYTES : MAX_CARD_BYTES);
  } finally {
    window.clearTimeout(timer);
    window.removeEventListener('focus', onFocus);
    input.remove();
  }
}

export default function LocalLibrary() {
  const { controller, model } = useLocalCardsController(cardsHost);
  const [archiveBusy, setArchiveBusy] = useState(false);
  const [backup, setBackup] = useState<BackupProgress | null>(null);
  const [stopping, setStopping] = useState(false);
  const archive = useMemo(() => createMobileArchiveHost(
    cardRepository, () => pickFile('zip'), setArchiveBusy, controller.actions.reload,
    progress => {
      setBackup(progress);
      if (!progress) setStopping(false);
    },
  ), [controller]);
  useEffect(() => () => archive.cancelBackup(), [archive]);
  const view = useLocalArchiveView(archive, { maxArchiveBytes: MAX_FILE_BYTES });
  const invalid = view.model.importError === STALE_IMPORT;
  const plan = invalid ? null : view.model.plan;
  const reviewing = plan !== null;
  const actions = invalid ? {
    ...view.actions,
    pickImportFile: () => { view.actions.cancelImport(); view.actions.pickImportFile(); },
  } : view.actions;
  const [preview, setPreview] = useState<LocalCardRecordV1 | null>(null);
  const details = useMemo(() => preview && previewLocalCardData(preview), [preview]);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [jsonBusy, setJsonBusy] = useState(false);
  const lock = useRef(false);
  const busy = model.pending !== null || archiveBusy || jsonBusy || reviewing;
  useLeaveGuard(() => controller.isBusy() || archiveBusy || lock.current || preview !== null || reviewing,
    backup ? '离开将停止后续备份。已保存的分包会保留，但本次备份可能不完整。确定离开？'
      : '本地库操作尚未完成，离开后将看不到本次预览或结果。确定离开？');

  async function importCard() {
    if (lock.current || controller.isBusy() || archiveBusy || reviewing) return;
    lock.current = true;
    setJsonBusy(true);
    setMessage('');
    setError('');
    try {
      if (!preview) {
        const bytes = await pickFile('json');
        if (!bytes) return;
        const card = await inspectJsonCard(bytes);
        const existing = await cardRepository.get(card.id);
        if (!existing) setPreview(card);
        else setMessage(existing.deletedAt ? '相同内容已在回收站，请从回收站恢复。' : '本机已有相同内容，已保留原卡。');
        return;
      }
      const result = await cardRepository.putIfAbsent(preview);
      setMessage('written' in result ? '已保存为未签名副本。' : '相同内容已存在，未覆盖原卡或回收站记录。');
      setPreview(null);
      if (controller.model.view === 'active') controller.actions.reload();
      else controller.actions.setView('active');
    } catch (cause) {
      setError(describeLibraryError(cause));
    } finally {
      lock.current = false;
      setJsonBusy(false);
    }
  }

  return (
    <section data-testid="page-local-library" className="mx-auto flex w-full max-w-4xl flex-col gap-5 px-4 py-6">
      <header className="space-y-1">
        <h1 className="flex items-center gap-2 text-xl font-semibold"><Library aria-hidden size={22} />本地库</h1>
        <p className="text-sm text-(--app-text-muted)">数据卡仅保存在本机。换设备或卸载前，请先导出归档。</p>
      </header>

      <section className="space-y-3 rounded-lg border border-(--app-border) bg-(--app-surface) p-4">
        <h2 className="font-medium">导入单张卡</h2>
        {reviewing && <p className="text-sm">请先在下方确认或取消归档导入，再修改本机卡片。</p>}
        <p className="text-sm text-(--app-text-muted)">选择角色或情景 JSON，含记录信息最多 1 MiB。导入的卡片会保存为未签名副本。</p>
        {preview && details && <div className="space-y-2">
          <h3 className="break-all text-sm font-medium">{LOCAL_CARD_TYPE_LABELS[preview.cardType]} · {preview.title}</h3>
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded border border-(--app-border) p-2 text-xs">
            {details.text}
          </pre>
          {details.truncated && <p className="text-xs text-(--app-text-muted)">仅预览开头，保存时会保留完整正文。</p>}
        </div>}
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="primary" className="min-h-11" disabled={busy} onClick={() => void importCard()}>
            <FileJson aria-hidden size={18} />
            {jsonBusy ? '处理中…' : preview ? '确认保存副本' : '选择 JSON 文件'}
          </Button>
          {preview && <Button type="button" className="min-h-11" disabled={busy}
            onClick={() => { setPreview(null); setError(''); }}>取消</Button>}
        </div>
        {message && <p role="status" className="text-sm">{message}</p>}
        {error && <p role="alert" className="text-sm text-(--app-accent-strong)">{error}</p>}
      </section>

      <LocalCardsPanel model={model} actions={controller.actions} disabled={archiveBusy || reviewing || jsonBusy || !!preview} />

      <fieldset className="min-w-0 space-y-2 [overflow-wrap:anywhere]" disabled={jsonBusy || !!preview || !!model.pending}>
        <legend className="font-medium">卡库备份与迁移</legend>
        <p className="text-sm text-(--app-text-muted)">
          大型卡库会拆成多份 V2 归档，包含回收站记录。每份解压后最多 8 MiB，单卡最多 1 MiB。
          请逐份选择保存位置并保留全部 ZIP。恢复时逐份选择文件，分别预检、确认导入。
        </p>
        {backup && <section aria-label="备份进度" className="space-y-2 rounded-lg border border-(--app-border) bg-(--app-surface) p-4">
          {backup.phase === 'planning'
            ? <p role="status" className="text-sm">正在统计卡片，已读取 {backup.scanned} 张…</p>
            : <>
              <p role="status" className="text-sm">
                {backup.phase === 'packing' ? '正在打包' : '请在系统文件选择器中保存'}第 {backup.part}/{backup.parts} 份。
                已确认保存 {backup.saved} 份，共 {backup.cards}/{backup.total} 张卡。
              </p>
              <progress className="w-full" value={backup.saved} max={backup.parts} aria-label="已确认保存的归档份数" />
            </>}
          <Button type="button" disabled={stopping} className="min-h-11" onClick={() => {
            setStopping(true);
            archive.cancelBackup();
          }}>{stopping ? '正在停止…' : '停止备份'}</Button>
        </section>}
        <LocalArchivePanel {...view} cardsOnly actions={actions} model={{
          ...view.model, plan, exportProgress: null,
          // 取消或失败时不再显示上一轮导出的成功提示。
          lastExport: view.model.exporting || view.model.exportError ? null : view.model.lastExport,
        }} />
      </fieldset>
    </section>
  );
}
