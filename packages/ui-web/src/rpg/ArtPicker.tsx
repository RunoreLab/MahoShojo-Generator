import { Suspense, useEffect, useId, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Check, Copy, Focus, Images, RefreshCw, RotateCcw, Sparkles } from 'lucide-react';
import { LOCAL_IMAGE_MAX_BYTES } from '@mahoshojo/contracts/local-image-assets';
import { inspectLocalImageRaster, LocalImageRejectedError } from '@mahoshojo/local-library/image-assets';
import { useLocalImagesController, type LocalImagesHost } from '../local-images';
import { validateLocalImageDecode } from '../local-images/browser-image';
import { BaseModal } from '../modal';
import { artPrompt } from './ArtScene';
import { Action, Feedback, field, muted } from './bits';
import { errorMessage, isRpgBusy, type Protection } from './useSession';

export interface RpgArtGeneratorProps {
  prompt: string;
  disabled: boolean;
  onBusy: (value: boolean) => void;
  onPending: (value: boolean) => void;
  onImage: (image: Blob, signal: AbortSignal) => Promise<void>;
}

export interface ArtServices {
  host: LocalImagesHost;
  protection: Protection;
  Generator?: ComponentType<RpgArtGeneratorProps>;
}

export const positions = {
  center: 'object-center', top: 'object-top', bottom: 'object-bottom', left: 'object-left', right: 'object-right',
};
const arrows = { center: Focus, top: ArrowUp, bottom: ArrowDown, left: ArrowLeft, right: ArrowRight };
const labels = { center: '居中', top: '靠上', bottom: '靠下', left: '靠左', right: '靠右' };
export type Position = keyof typeof positions;
type Candidate = { bytes: Uint8Array; url: string; generated: boolean };

interface DialogProps {
  children: ReactNode;
  tools: ArtServices;
  kind: string;
  name: string;
  position?: Position;
  apply: (value: { image: string; position: Position } | null) => void;
  close: () => void;
}

export function ArtDialog({ tools, name, kind, children, position, apply, close }: DialogProps) {
  const { host, protection, Generator } = tools;
  const uid = useId();
  const { model, controller } = useLocalImagesController(host);
  const [candidate, setCandidate] = useState<Candidate | null>(null);
  const [framing, setFraming] = useState<Position>(position ?? 'center');
  const [prompt, setPrompt] = useState(() => artPrompt(kind, name));
  // Keep the provider's task and repeat-generation warning across collapse/expand.
  const [promptPanel, setPromptPanel] = useState<'idle' | 'shown' | 'hidden'>('idle');
  const showPrompt = promptPanel === 'shown';
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [pending, setPending] = useState(false);
  const previewBox = useRef<HTMLDivElement>(null);
  const reading = useRef(false);
  const alive = useRef(false);
  const dirty = candidate?.generated || pending;
  const preview = model.preview;
  const busy = model.busy || loading || generating || saving;
  const previewUrl = candidate?.url ?? preview?.url;

  useEffect(() => {
    const flags = protection.current;
    alive.current = true;
    return () => {
      alive.current = false;
      flags.editing = false;
      flags.generating = false;
    };
  }, [protection]);
  useEffect(() => { protection.current.editing = dirty; }, [dirty, protection]);
  useEffect(() => () => { if (candidate) URL.revokeObjectURL(candidate.url); }, [candidate]);

  useEffect(() => {
    if (previewUrl) previewBox.current?.scrollIntoView?.({ block: 'nearest' });
  }, [previewUrl]);

  function discard() {
    return !dirty || window.confirm('尚有生成结果未保存或任务待核实。关闭后不会取消远端任务，确定离开？');
  }
  function dismiss() {
    if (!reading.current && !isRpgBusy(protection.current) && discard()) close();
  }
  function finish(image: string | null) {
    apply(image ? { image, position: framing } : null);
    close();
  }
  async function previewFile(blob: Blob, signal?: AbortSignal) {
    const generated = !!signal;
    if (reading.current || protection.current.writing) return;
    if (!generated && (protection.current.generating || (candidate?.generated && !discard()))) return;
    reading.current = true;
    setLoading(true);
    setError('');
    try {
      if (!blob.size || blob.size > LOCAL_IMAGE_MAX_BYTES) throw new Error('图片不能为空或超过 10 MiB。');
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const { mimeType } = inspectLocalImageRaster(bytes);
      await validateLocalImageDecode(bytes);
      if (signal?.aborted) throw new Error('已停止等待。');
      if (!alive.current) return;
      controller.actions.closePreview();
      setCandidate({ bytes, url: URL.createObjectURL(new Blob([bytes], { type: mimeType })), generated });
      setFraming('center');
    } catch (cause) {
      if (generated) throw cause;
      setError(errorMessage(cause, '无法读取原图，请检查图片后重试。') + (previewUrl ? '仍保留上次预览。' : ''));
    } finally {
      reading.current = false;
      setLoading(false);
    }
  }
  async function save() {
    if (busy || isRpgBusy(protection.current) || (!candidate && !preview)) return;
    if (pending && !discard()) return;
    protection.current.writing = true;
    setSaving(true);
    setError('');
    let submitted = false;
    try {
      if (candidate) {
        const title = ('历练 · ' + name).replace(/\p{Cc}/gu, ' ').trim();
        submitted = true;
        const result = await host.store.save(title, candidate.bytes);
        submitted = false;
        if (result.asset.deletedAt !== null) throw new Error('同一原图已在回收站，请先到本地图库恢复。');
        if (alive.current) finish(result.asset.id);
      } else if (preview) finish(preview.asset.id);
    } catch (cause) {
      if (submitted && !(cause instanceof LocalImageRejectedError)) {
        setError('原图保存结果尚未确认。请刷新图库核实，同一图片重试不会重复保存。');
      } else setError(errorMessage(cause, '插图未能应用，请检查本机存储权限。'));
    } finally {
      protection.current.writing = false;
      setSaving(false);
    }
  }

  return <BaseModal isOpen title={<span className="max-[360px]:text-sm">换图<span className="max-[360px]:sr-only"> · {name}</span></span>} onClose={dismiss} maxWidthClassName="max-w-xl" closeOnBackdrop={false}
    footer={<div className="flex justify-end">
      <Action main disabled={busy || !previewUrl} icon={Check} onClick={() => void save()} className="px-2 max-[360px]:[&>svg]:hidden"
        aria-label={saving ? '保存中' : candidate ? '存入本地图库并使用' : '使用这张图'}>
        {saving ? '保存中…' : candidate ? <span><span className="max-[360px]:hidden">存入本地图库并</span>使用</span> : '使用这张图'}
      </Action>
    </div>}>
    <div className="min-w-0 space-y-3 [overflow-wrap:anywhere]">
      <p className={muted}>同一角色的同种牌共用插图。换图只在本机生效，不随历练存档导出。移除原图后恢复默认插图。</p>
      <div ref={previewBox} className="mx-auto aspect-[2/1] w-full max-w-xs overflow-hidden rounded-xl bg-(--app-surface-60)">
        {previewUrl ?
          // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Failed previews cannot be applied.
          <img src={previewUrl} alt="牌面构图预览" className={'size-full object-cover ' + positions[framing]} onError={() => {
            if (candidate) { setCandidate(null); setError('原图无法显示，请重新选择。'); }
            else controller.actions.previewFailed(previewUrl);
          }} /> : children}
      </div>
      {previewUrl && <div className="flex flex-wrap justify-center gap-1" role="group" aria-label="构图位置">
        {(Object.keys(positions) as Position[]).map(at =>
          <Action icon={arrows[at]} key={at} disabled={busy} className="px-1" size="sm" selected={framing === at} onClick={() => setFraming(at)}>{labels[at]}</Action>)}
      </div>}
      {candidate && <p className={muted}>确认后将原图存入本地图库，并应用到这张牌。</p>}
      {position && <Action size="sm" disabled={busy} icon={RotateCcw} onClick={() => {
        if (!discard()) return;
        try { finish(null); } catch (cause) { setError(errorMessage(cause, '恢复默认失败。')); }
      }}>恢复默认</Action>}
      {(error || model.error || model.loadError) && <Feedback error>{error || model.error || model.loadError}</Feedback>}
      {(model.busy || loading) && <p role="status" className={muted}>正在读取图片…</p>}
      <div className="flex flex-wrap items-end gap-2">
        <label htmlFor={uid + '-list'} className="min-w-0 flex-1 text-sm font-medium">本地图库
          <select id={uid + '-list'} className={field} disabled={busy || !model.items.length} value={preview?.asset.id ?? ''}
            onChange={event => {
              const item = model.items.find(asset => asset.id === event.target.value);
              if (!item || (candidate?.generated && !discard())) return;
              setError(''); setCandidate(null); setFraming('center'); controller.actions.preview(item);
            }}>
            <option value="" disabled>{model.items.length ? '选择原图预览' : model.loadError ? '暂不可用' : '还没有图片'}</option>
            {model.items.map(item => <option key={item.id} value={item.id}>{item.title} · {item.width} × {item.height} · {item.id.slice(6, 12)}</option>)}
          </select>
        </label>
        <Action icon={RefreshCw} disabled={busy} onClick={() => {
          controller.actions.closePreview(); controller.actions.reload(); setError('');
        }}>刷新</Action>
        {model.nextCursor && <Action icon={Images} disabled={busy} onClick={controller.actions.loadMore}>更多</Action>}
      </div>
      <label htmlFor={uid + '-file'} className="block text-sm font-medium">从设备选择原图
        <input aria-label="从设备选择原图" type="file" id={uid + '-file'} disabled={busy} accept="image/png,image/jpeg,image/webp"
          className="mt-1 block w-full min-w-0 max-w-full rounded-lg border border-(--app-input-border) p-2"
          onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file) void previewFile(file);
          }} />
      </label>
      <p className={muted}>静态 PNG、JPEG 或 WebP，最多 10 MiB，单边不超过 8192 像素且总计不超过 16 MP。构图调整不改写原图。</p>
      <Action icon={Sparkles} disabled={generating} aria-expanded={showPrompt} aria-controls={uid + '-generator'}
        onClick={() => setPromptPanel(showPrompt ? 'hidden' : 'shown')}>
        {Generator ? '用 AI 生成插图' : '准备生图提示词'}
      </Action>
      <div id={uid + '-generator'} hidden={!showPrompt} className="space-y-2">
        <label htmlFor={uid + '-prompt'} className="block text-sm font-medium">生图提示词
          <textarea aria-label="生图提示词" id={uid + '-prompt'} rows={3} maxLength={1200} value={prompt} className={field} disabled={generating || pending}
            onChange={e => { setPrompt(e.target.value); setCopied(false); }} />
        </label>
        <Action icon={Copy} size="sm" disabled={!prompt.trim()} onClick={async () => {
          try { await navigator.clipboard.writeText(prompt); setCopied(true); }
          catch { setError('复制失败，请手动选中提示词复制。'); }
        }}>{copied ? '已复制' : '复制提示词'}</Action>
        {Generator && promptPanel !== 'idle' ? <Suspense fallback={<p role="status">正在加载生图工具…</p>}>
          <Generator prompt={prompt} disabled={busy} onBusy={value => {
            protection.current.generating = value; setGenerating(value);
          }} onPending={setPending} onImage={previewFile} />
        </Suspense> :
          <p className={muted}>在可用的生图渠道生成插图，下载原图后从上方选择。此操作不会自动发送提示词。</p>}
      </div>
    </div>
  </BaseModal>;
}
