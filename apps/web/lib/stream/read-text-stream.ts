import {
  createStreamReadWithTimeout,
  STREAM_READ_IDLE_TIMEOUT_MS,
  STREAM_READ_TOTAL_TIMEOUT_MS,
  type StreamReadTimeoutMode,
  type StreamSoftTimeoutEvent,
} from '@/lib/stream/timeout';

export type ReadTextStreamFromResponseOptions = {
  label?: string;
  idleTimeoutMs?: number;
  totalTimeoutMs?: number;
  /**
   * 空闲超时默认切断，soft 仅提示。总时长始终只提示。
   */
  timeoutMode?: StreamReadTimeoutMode;
  onSoftTimeout?: (event: StreamSoftTimeoutEvent) => void;
  onText?: (text: string) => void;
};

export async function readTextStreamFromResponse(
  response: Response,
  options: ReadTextStreamFromResponseOptions = {}
): Promise<string> {
  const reader = response.body?.getReader() ?? null;
  if (!reader) {
    throw new Error('无法读取响应流，请使用最新版本的浏览器。');
  }

  const decoder = new TextDecoder();
  let accumulatedText = '';
  const timeoutMode: StreamReadTimeoutMode = options.timeoutMode === 'soft' ? 'soft' : 'hard';

    const readWithTimeout = createStreamReadWithTimeout({
      label: options.label,
      mode: timeoutMode,
      totalTimeoutMode: 'soft',
      idleTimeoutMs: options.idleTimeoutMs ?? STREAM_READ_IDLE_TIMEOUT_MS,
      totalTimeoutMs: options.totalTimeoutMs ?? STREAM_READ_TOTAL_TIMEOUT_MS,
      onTimeout: () => {
        try {
          void reader.cancel('timeout').catch(() => {});
        } catch {
          // ignore
        }
      },
      onSoftTimeout: (event) => {
        options.onSoftTimeout?.(event);
      },
    });

  while (true) {
    const { value, done } = await readWithTimeout(reader);
    if (done) break;
    if (!value) continue;
    accumulatedText += decoder.decode(value, { stream: true });
    options.onText?.(accumulatedText);
  }

  accumulatedText += decoder.decode();
  options.onText?.(accumulatedText);
  return accumulatedText;
}
