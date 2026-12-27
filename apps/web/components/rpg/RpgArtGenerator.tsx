'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Sparkles, X } from 'lucide-react';
import { DEFAULT_MODELSCOPE_MODEL, type ModelScopePresetSize } from '@mahoshojo/ai-core/modelscope';
import { LOCAL_IMAGE_MAX_BYTES } from '@mahoshojo/contracts/local-image-assets';
import { GenerationActionButton } from '@mahoshojo/ui-web/generation-actions';
import { ImageGenerationFeedback, ModelScopeSettingsFields } from '@mahoshojo/ui-web/image-generation';
import type { RpgArtGeneratorProps } from '@mahoshojo/ui-web/rpg';
import { generateTachieWithProgress, type TachieGenerationRequest, type TachieGenerationResult } from '@/lib/tachie/manager';
import { normalizeModelScopeToken } from '@/lib/tachie/modelscope/error';

// Only the fixed ModelScope adapter can supply this URL. A local card, file or prompt cannot
// point the browser at an arbitrary endpoint. Do not forward credentials to the image host.
function imageAddress(raw: string) {
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.port || url.username || url.password
    || !(url.hostname.endsWith('.modelscope.cn') || /\.oss-[a-z0-9-]+\.aliyuncs\.com$/u.test(url.hostname))) {
    throw new Error('请到提供方核实图片来源。');
  }
  return url.href;
}

async function downloadResult(url: string, signal: AbortSignal) {
  const response = await fetch(url, { signal, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
  if (!response.ok || !response.body) throw new Error('图片下载失败。');
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let total = 0;
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) return new Blob(chunks);
      total += value.length;
      if (total > LOCAL_IMAGE_MAX_BYTES) throw new Error('图片超过 10 MiB。');
      chunks.push(new Uint8Array(value));
    }
    throw new Error('已停止下载。');
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

type Feedback = Pick<TachieGenerationResult, 'error' | 'outcome' | 'generateUuid'>;

export function RpgArtGenerator({ prompt, disabled, onImage, onPending, onBusy }: RpgArtGeneratorProps) {
  const uid = useId();
  const [token, setToken] = useState('');
  const [model, setModel] = useState(DEFAULT_MODELSCOPE_MODEL);
  const [size, setSize] = useState<ModelScopePresetSize>('1664x928');
  const [result, setResult] = useState<Feedback | null>(null);
  const [download, setDownload] = useState('');
  const [status, setStatus] = useState<{ progress: number | null; text: string } | null>(null);
  const request = useRef<TachieGenerationRequest | null>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => {
    active.current?.abort();
    active.current = null;
    request.current = null;
  }, []);

  const waiting = result?.outcome === 'unresolved' || result?.outcome === 'stopped';
  async function run(resume = false) {
    if (active.current || disabled || (!resume && waiting)) return;
    const id = resume ? result?.generateUuid : undefined;
    const params = resume ? request.current : {
      prompt: prompt.trim(), source: 'modelscope', modelscopeToken: normalizeModelScopeToken(token), modelscopeModel: model,
      modelscopeSize: size,
    } satisfies TachieGenerationRequest;
    if (!params?.modelscopeToken || !params.prompt || (resume && !id)) return;
    if (!resume && result?.outcome === 'completed' && !window.confirm('再次生成可能计费，新图将替换当前预览，确定继续？')) return;
    const controller = new AbortController();
    active.current = controller;
    request.current = params;
    onBusy(true);
    setStatus({ progress: null, text: resume ? '正在查询原任务…' : '正在提交生图请求…' });
    setDownload('');
    setResult(null);
    let taskId = id;
    try {
      const response = await generateTachieWithProgress({ ...params, resumeTaskId: id, signal: controller.signal }, (progress, text) => {
        if (active.current === controller) setStatus({ progress, text });
      });
      if (active.current !== controller) return;
      taskId = response.generateUuid ?? id;
      if (!response.success || !response.imageUrl) {
        const outcome = response.outcome ?? 'unresolved';
        setResult({ outcome, generateUuid: taskId, error: outcome === 'failed' ? '生图失败，请检查模型、提示词和令牌。' :
          outcome === 'stopped' ? undefined : '任务结果尚未确认，请核实提供方记录或继续查询原任务。' });
        if (outcome === 'failed') request.current = null;
        onPending(outcome !== 'failed');
        return;
      }
      setStatus({ progress: null, text: '生图已完成，正在读取原图…' });
      const url = imageAddress(response.imageUrl);
      setDownload(url);
      const file = await downloadResult(url, controller.signal);
      if (active.current !== controller || controller.signal.aborted) throw new Error('已停止等待。');
      await onImage(file, controller.signal);
      if (active.current !== controller) return;
      if (controller.signal.aborted) throw new Error('已停止等待。');
      setResult({ outcome: 'completed', generateUuid: taskId });
      request.current = null;
      onPending(false);
    } catch {
      if (active.current !== controller) return;
      setResult({ outcome: controller.signal.aborted ? 'stopped' : 'unresolved', generateUuid: taskId,
        error: taskId ? '暂时无法载入原图。请先核实原任务，或下载原图后从设备选择。' : '无法确认任务是否已提交，请先核实提供方记录。' });
      onPending(true);
    } finally {
      if (active.current === controller) {
        active.current = null;
        setStatus(null);
        onBusy(false);
      }
    }
  }

  return <div className="space-y-3 rounded-xl border border-(--app-border-strong) p-3">
    <p className="text-sm leading-relaxed text-(--app-text-muted)">点击生成后，本站会将上方提示词、模型、尺寸和令牌转交 ModelScope。提示词可能经过站方安全审核。生图可能消耗额度或计费。令牌仅在本次弹窗中使用。</p>
    <label htmlFor={uid} className="block text-sm font-medium">ModelScope 令牌
      <input id={uid} type="password" autoComplete="off" disabled={disabled || waiting} value={token}
        onChange={event => setToken(event.target.value)} className="input-field mt-1 w-full text-sm" />
    </label>
    <ModelScopeSettingsFields compact size={size} onSizeChange={setSize} model={{ value: model, onChange: setModel }}
      disabled={disabled || waiting} />
    {!waiting && <GenerationActionButton variant="primary" onClick={() => void run()}
      disabled={disabled || !normalizeModelScopeToken(token) || !prompt.trim()}>
      <Sparkles aria-hidden="true" className="size-4" />生成插图
    </GenerationActionButton>}
    <ImageGenerationFeedback busy={!!status} progress={status?.progress ?? null} statusText={status?.text}
      onStop={() => active.current?.abort()} taskId={result?.generateUuid} error={result?.error} outcome={result?.outcome}
      onResume={waiting && result.generateUuid && !disabled ? () => void run(true) : undefined} />
    {waiting && <GenerationActionButton disabled={disabled} onClick={() => {
      if (!window.confirm('这不会取消已提交的任务。已核实提供方记录，仍要放弃跟踪原任务？')) return;
      request.current = null; setResult(null); setDownload(''); onPending(false);
    }}><X className="size-4" aria-hidden="true" />放弃跟踪原任务</GenerationActionButton>}
    {result?.outcome === 'completed' && <p role="status" className="text-sm">插图已生成，请在上方预览并确认保存。</p>}
    {download && <a className="block text-sm text-(--app-accent-strong) underline" href={download} target="_blank"
      rel="noopener noreferrer" referrerPolicy="no-referrer">在新标签页查看或下载生成原图</a>}
  </div>;
}
