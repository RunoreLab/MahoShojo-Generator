// Both /battle and /arena retain this import surface while using the pure core.
import { describeArenaRecovery } from '@mahoshojo/ai-core/arena-generation';

export const formatStreamMetaStatus = (debug: { parseOk?: boolean; raw?: string | null; rawTruncated?: boolean }) => {
  if (!debug.parseOk) return '解析失败';
  const recovery = describeArenaRecovery(debug.raw);
  return recovery ? `容错恢复成功（${recovery}）` : '解析成功';
};

export {
  STREAM_UPDATE_META_MARKERS,
  STREAM_TELEMETRY_META_MARKER,
  StreamUpdateMetaSchema,
  StreamTelemetryMetaSchema,
  findStreamUpdateMetaStart,
  stripStreamUpdateMetaComment,
  stripAllStreamMetaComments,
  extractStreamUpdateMeta,
  extractStreamTelemetryMeta,
  splitStreamMeta,
} from '@mahoshojo/ai-core/arena-generation';
export type {
  StreamUpdateMetaStartKind,
  StreamUpdateMetaStartHit,
  StreamUpdateMeta,
  StreamTelemetryMeta,
  StreamUpdateImpact,
  NormalizedStreamUpdateMeta,
  ExtractedStreamMeta,
  NormalizedStreamTelemetryMeta,
  ExtractedStreamTelemetryMeta,
  StrippedStreamMetaComment,
} from '@mahoshojo/ai-core/arena-generation';
