// Pure framing only. Completion, output budgets and authority remain host-owned.
import { META_COMMENT_START as META_START, RECOVERY_LIMIT, recoverArenaTrailer, recoveryStart } from './stream-recovery';
export type ArenaStreamMetaEvent = {
  type: 'meta' | 'meta_error';
  data: Record<string, unknown>;
};

const META_GUARD_CHARS = 256;
const META_RAW_LIMIT = 8_000;

export type ArenaStreamProjectionResult = {
  metaEvent: ArenaStreamMetaEvent | null;
  /** Exact control suffix retained for plain-text failure diagnostics, never executable target bytes. */
  rawTail: string;
};

export type ArenaStreamProjector = {
  // eslint-disable-next-line no-unused-vars -- Type-only parameter documents the chunk contract.
  push(_chunk: string): string[];
  // eslint-disable-next-line no-unused-vars -- EOF alone is not evidence of a normal provider stop.
  finish(_completed?: boolean): { markdown: string[] };
  result(): ArenaStreamProjectionResult;
};

export const createArenaStreamProjector = (
  options: { expectsMeta: boolean; strictTrailer?: boolean; recoverMarkdown?: boolean; combatants?: unknown },
): ArenaStreamProjector => {
  const recover = options.expectsMeta && options.recoverMarkdown && !options.strictTrailer;
  let held = '';
  let context = '';
  let pending = '';
  let metaBuffer: string | null = null;
  let trailing = '';
  let finished = false;
  let rawTail = '';
  let metaEvent: ArenaStreamMetaEvent | null = null;

  const push = (chunk: string): string[] => {
    if (finished) throw new Error('ARENA_STREAM_PROJECTOR_FINISHED');
    if (!chunk) return [];
    if (!options.expectsMeta) return [chunk];
    if (metaBuffer !== null) {
      const endBefore = metaBuffer.indexOf('-->');
      if (endBefore >= 0) {
        trailing += chunk;
        return [];
      }
      metaBuffer += chunk;
      const end = metaBuffer.indexOf('-->');
      if (end >= 0) {
        trailing += metaBuffer.slice(end + '-->'.length);
        metaBuffer = metaBuffer.slice(0, end + '-->'.length);
      }
      return [];
    }

    pending += chunk;
    const match = META_START.exec(pending);
    if (match && typeof match.index === 'number') {
      const markdown = held + pending.slice(0, match.index);
      held = '';
      metaBuffer = pending.slice(match.index);
      pending = '';
      const end = metaBuffer.indexOf('-->');
      if (end >= 0) {
        trailing = metaBuffer.slice(end + '-->'.length);
        metaBuffer = metaBuffer.slice(0, end + '-->'.length);
      }
      return markdown ? [markdown] : [];
    }

    if (pending.length <= META_GUARD_CHARS) return [];
    let safe = pending.slice(0, pending.length - META_GUARD_CHARS);
    if (recover) {
      // Scan only the fresh window per push. A possible trailer stays private until EOF.
      const start = held ? 0 : recoveryStart((context ? 'x' : '') + pending) - (context ? 1 : 0);
      if (start >= 0 && start < safe.length) {
        held += safe.slice(start);
        safe = safe.slice(0, start);
        if (held.length > RECOVERY_LIMIT) {
          safe += held.slice(0, -RECOVERY_LIMIT);
          held = held.slice(-RECOVERY_LIMIT);
        }
      }
      if (safe) context = (context + safe).slice(-64);
    }
    pending = pending.slice(-META_GUARD_CHARS);
    return safe ? [safe] : [];
  };

  const parseMeta = (): ArenaStreamMetaEvent | null => {
    if (!metaBuffer) {
      return options.expectsMeta
        ? {
          type: 'meta_error',
          data: { parseOk: false, error: '未检测到 MAHOSHOJO_ARENA_META' },
        }
        : null;
    }
    const raw = metaBuffer;
    const marker = META_START.exec(raw);
    const end = raw.lastIndexOf('-->');
    if (!marker || end < 0) {
      return {
        type: 'meta_error',
        data: {
          parseOk: false,
          error: 'MAHOSHOJO_ARENA_META 未闭合',
          raw: raw.slice(0, 2_000),
          rawTruncated: raw.length > 2_000,
        },
      };
    }
    const payloadStart = marker.index + marker[0].length;
    const jsonText = raw.slice(payloadStart, end).trim().replace(/^[:=]\s*/u, '');
    try {
      const meta = JSON.parse(jsonText) as unknown;
      if (!meta || typeof meta !== 'object' || Array.isArray(meta)) throw new Error('invalid');
      return {
        type: 'meta',
        data: {
          parseOk: true,
          meta,
          raw: raw.slice(0, META_RAW_LIMIT),
          rawTruncated: raw.length > META_RAW_LIMIT,
        },
      };
    } catch {
      return {
        type: 'meta_error',
        data: {
          parseOk: false,
          error: 'MAHOSHOJO_ARENA_META JSON 无效',
          raw: raw.slice(0, 2_000),
          rawTruncated: raw.length > 2_000,
        },
      };
    }
  };

  return Object.freeze({
    push,
    finish(completed = true): { markdown: string[] } {
      if (finished) return { markdown: [] };
      finished = true;
      rawTail = (metaBuffer ?? '') + trailing;
      metaEvent = options.expectsMeta ? parseMeta() : null;
      if (options.strictTrailer && trailing.trim()) {
        metaEvent = { type: 'meta_error', data: { parseOk: false, error: 'MAHOSHOJO_ARENA_META 必须位于输出结尾' } };
      }
      if (recover && !metaBuffer) {
        pending = held + pending;
        const candidate = completed ? recoverArenaTrailer(context + pending, options.combatants) : null;
        if (candidate && candidate.strippedMarkdown.length >= context.length) {
          pending = candidate.strippedMarkdown.slice(context.length);
          rawTail = candidate.rawComment;
          const raw = rawTail.slice(0, META_RAW_LIMIT);
          const rawTruncated = rawTail.length > META_RAW_LIMIT;
          metaEvent = candidate.meta
            ? { type: 'meta', data: { parseOk: true, meta: candidate.meta, raw, rawTruncated } }
            : { type: 'meta_error', data: { parseOk: false, error: candidate.error, raw, rawTruncated } };
        }
      } else if (recover && completed && metaBuffer && !trailing.trim()) {
        const meta = metaEvent?.data.meta as Record<string, unknown> | undefined;
        if (!meta || (!meta.report && !meta.impacts && (meta.data || meta.meta || meta.payload))) {
          const candidate = recoverArenaTrailer(metaBuffer, options.combatants, true);
          if (candidate?.meta) {
            metaEvent = { type: 'meta', data: { parseOk: true, meta: candidate.meta,
              raw: metaBuffer.slice(0, META_RAW_LIMIT), rawTruncated: metaBuffer.length > META_RAW_LIMIT } };
          }
        }
      }
      const markdown = [pending, ...(options.strictTrailer ? [] : [trailing])].filter(Boolean);
      pending = '';
      trailing = '';
      return { markdown };
    },
    result: () => ({ metaEvent, rawTail }),
  });
};
