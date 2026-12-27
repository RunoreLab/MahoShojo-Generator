import { useEffect, useRef, useState } from 'react';
import type { GameCardForgeRuntimeState } from '@mahoshojo/domain/card-forge-document';
import { Button } from '@mahoshojo/ui-web/card-library';
import {
  CardForgePageView, CardForgeThemeEditor, CardForgeWorkspace, DEFAULT_IMAGE_TRANSFORM, GameCardFace, ImageCropEditor,
} from '@mahoshojo/ui-web/card-forge';
import '@mahoshojo/ui-web/card-forge.css';
import { buildSafeFileName, DENY_SNAPDOM_MEDIA } from '@mahoshojo/ui-web/client';
import { useLeaveGuard } from '../../platform/navigation';
import { ForgeFaceFields } from './ForgeFaceFields';
import { captureForgeImage, createForgeCard, formatForgeCard, readForgeDocument, readForgeImage } from './forge-file';
import { checkExportSize, type CreativePageProps } from './ports';

export default function CardForgePage({ download, downloadBytes }: CreativePageProps) {
  const [card, setCard] = useState(createForgeCard);
  const [source, setSource] = useState<{ bytes: Uint8Array; name: string; warning: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ target: 'document' | 'image' | 'export'; text: string }>();
  const [notice, setNotice] = useState('');
  const dirty = useRef(false);
  const lock = useRef(false);
  const mounted = useRef(true);
  useLeaveGuard(() => dirty.current || lock.current, '离开将丢失当前卡面编辑，请先确认工坊存档已保存。确定离开？');
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  function change(patch: Partial<GameCardForgeRuntimeState>) {
    if (lock.current) return;
    dirty.current = true;
    setCard(previous => ({ ...previous, ...patch }));
    setError(undefined);
    setNotice('');
  }

  function setWorking(value: boolean) {
    lock.current = value;
    setBusy(value);
    if (value) { setError(undefined); setNotice(''); }
  }

  async function run(operation: () => Promise<void>, target: 'document' | 'image' | 'export' = 'export') {
    if (lock.current) return;
    setWorking(true);
    try { await operation(); }
    catch (cause) {
      if (mounted.current) setError({ target, text: cause instanceof Error ? cause.message : '操作未完成，已保留当前卡面。' });
    } finally { if (mounted.current) setWorking(false); }
  }

  function openFile(input: HTMLInputElement, image: boolean) {
    const file = input.files?.[0];
    input.value = '';
    if (!file || lock.current) return;
    if (!image && dirty.current && !window.confirm('确认放弃当前编辑并载入另一张卡牌？')) return;
    void run(async () => {
      if (image) {
        const imageUrl = await readForgeImage(file);
        if (!mounted.current) return;
        const next = { ...card, imageUrl, imageSource: 'uploaded' as const, imageTransform: DEFAULT_IMAGE_TRANSFORM };
        formatForgeCard(next);
        dirty.current = true;
        setCard(next);
      } else {
        const { state, original, warning } = await readForgeDocument(file);
        if (!mounted.current) return;
        dirty.current = false;
        setCard(state);
        setSource({ bytes: original, name: file.name, warning });
      }
    }, image ? 'image' : 'document');
  }

  function exportJson() {
    void run(async () => {
      const name = buildSafeFileName('卡牌_' + (card.faceData.cardName.trim() || '未命名'), 'json');
      await download(name, formatForgeCard(card), 'application/json');
      dirty.current = false;
      if (mounted.current) setNotice('工坊存档已保存。');
    });
  }

  return <CardForgePageView homeLink={null} description="手动制作卡面，或导入工坊存档、卡面 JSON 和旧版元数据。所有编辑都在本机完成。">
    <CardForgeWorkspace>
      <fieldset className="min-w-0 space-y-4" disabled={busy}>
        <div className="card-forge-panel space-y-3 rounded-2xl p-4">
          <label className="block">
            <span className="input-label">载入 JSON（最多 8 MiB）</span>
            <input type="file" accept=".json,application/json" className="input-field" onChange={event => openFile(event.currentTarget, false)} />
          </label>
          {error?.target === 'document' && <p role="alert">{error.text}</p>}
          {source && <>
            <p className="break-words text-sm">已导入 {source.name}。编辑存档只包含卡面与可用插图，可另存原件保留旧字段。</p>
            {source.warning && <p role="status" className="text-sm">{source.warning}</p>}
            <Button onClick={() => void run(async () => {
              await downloadBytes(buildSafeFileName(source.name.replace(/\.json$/i, '') + '-原件', 'json'), source.bytes, 'application/json');
            }, 'document')}>另存 JSON 原件</Button>
          </>}
        </div>
        <ForgeFaceFields face={card.faceData} onChange={patch => change({ faceData: { ...card.faceData, ...patch } })} />
        <CardForgeThemeEditor color={card.faceData.themeColor} onChange={themeColor => change({ faceData: { ...card.faceData, themeColor } })} />
        <section className="card-forge-panel space-y-3 rounded-2xl p-4">
          <label className="block">
            <span className="input-label">本地插图（PNG、JPEG 或 WebP）</span>
            <input className="input-field" type="file" accept="image/png,image/jpeg,image/webp"
              onChange={event => openFile(event.currentTarget, true)} />
          </label>
          <p className="text-xs text-(--app-text-muted)">存档会嵌入原图。请选择小于 6 MiB 的静态图片，单边不超过 8192 像素，总计不超过 16 MP。</p>
          {error?.target === 'image' && <p role="alert">{error.text}</p>}
          {card.imageUrl && <>
            <ImageCropEditor imageUrl={card.imageUrl} imageAspectRatio={card.imageAspectRatio} imageTransform={card.imageTransform}
              onAspectRatioChange={imageAspectRatio => change({ imageAspectRatio })} onTransformChange={imageTransform => change({ imageTransform })}
              onReset={() => change({ imageTransform: DEFAULT_IMAGE_TRANSFORM })} />
            <Button onClick={() => change({ imageUrl: null, imageSource: null, imageTransform: DEFAULT_IMAGE_TRANSFORM })}>移除插图</Button>
          </>}
        </section>
      </fieldset>
      <section aria-label="预览和导出" className="min-w-0 space-y-4">
        <Button className="w-full" variant="primary" onClick={exportJson} disabled={busy}>导出工坊存档 JSON</Button>
        {busy && <p role="status">正在处理文件…</p>}
        {notice && <p role="status">{notice}</p>}
        {error?.target === 'export' && <p role="alert" className="break-words">{error.text}</p>}
        <GameCardFace faceData={card.faceData} imageUrl={card.imageUrl} imageTransform={card.imageTransform}
          imageAspectRatio={card.imageAspectRatio} logoUrl="/logo-white.svg" mediaAdapter={DENY_SNAPDOM_MEDIA}
          captureImage={captureForgeImage} disabled={busy} canStartExport={() => !lock.current} onExportStateChange={setWorking}
          onExportError={() => setError({ target: 'export', text: 'PNG 未保存。可重试，或精简卡面后另存。' })}
          saveButtonLabel="导出卡牌 PNG" imageSaveMode="download" downloadImage={async (blob, name) => {
            checkExportSize(blob.size);
            const bytes = new Uint8Array(await blob.arrayBuffer());
            if (mounted.current) await downloadBytes(buildSafeFileName(name.replace(/\.png$/i, ''), 'png', '卡牌'), bytes, 'image/png');
          }} />
      </section>
    </CardForgeWorkspace>
  </CardForgePageView>;
}
