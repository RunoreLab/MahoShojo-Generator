import {
  buildFreeStreamPrompt, createFreeGenerationConfig, FREE_GENERATION_SCHEMA_IDS,
  isFreeStreamSchemaId, sanitizeFreeCard, validateFreeOutput,
  type FreeSchemaId, type FreeStructuredPromptInput,
} from '@mahoshojo/ai-core/free-generation';
import { buildStructuredJsonInstructionFromZodSchema, parseStructuredJsonWithSchema } from '@mahoshojo/ai-core/structured-json';
import { isLoopbackHost } from '@mahoshojo/contracts/provider-profile';
import { buildGeneralCharacterCardFromMarkdown, buildGeneralScenarioCardFromMarkdown } from '@mahoshojo/domain/markdown-card';
import { deriveLocalDataCardIdV1, digestLocalCardPayloadV1 } from '@mahoshojo/local-library/digest';
import { LocalCardRecordV1Schema, type LocalCardRecordV1 } from '@mahoshojo/local-library/record';
import { buildSafeFileName } from '@mahoshojo/ui-web/client';
import type { GenerationMode } from '@mahoshojo/ui-web/details-controls';

import { MAX_CARD_BYTES } from '../../platform/archive';
import { MobileError } from '../../platform/bridge';
import { cardRepository } from '../../platform/cards';
import { generateDirect, type DirectMessage, type DirectProfile } from '../../platform/direct';
import { download } from '../../platform/files';

export type FreeInput = FreeStructuredPromptInput & { mode: GenerationMode };
export type FreeResult = { record: LocalCardRecordV1; schema: FreeSchemaId; byteLength: number };

function messagesFor(input: FreeInput): DirectMessage[] {
  if (!input.prompt.trim()) throw new MobileError('请先输入提示词。');
  if (!FREE_GENERATION_SCHEMA_IDS.includes(input.schema)) throw new MobileError('请选择支持的数据卡模板。');
  if (input.mode === 'stream') {
    if (!isFreeStreamSchemaId(input.schema)) throw new MobileError('流式预览只支持通用角色和通用情景。');
    return [{ role: 'user', content: buildFreeStreamPrompt({ ...input, schema: input.schema }) }];
  }
  const config = createFreeGenerationConfig(input.schema);
  return [
    { role: 'system', content: config.systemPrompt + '\n\n' + buildStructuredJsonInstructionFromZodSchema(config.schema) },
    { role: 'user', content: config.promptBuilder(input) },
  ];
}

// 显示方式与传输分离。结构化输出也只发一次，提取与修复 JSON 全部在本机完成。
function parseCard(input: FreeInput, text: string, timestamp: string) {
  if (!text.trim()) throw new MobileError('没有收到可用正文。');
  if (input.mode === 'stream') {
    return input.schema === 'general-scenario'
      ? buildGeneralScenarioCardFromMarkdown({ markdown: text, defaultTitle: '情景' }).card
      : buildGeneralCharacterCardFromMarkdown({ markdown: text, defaultName: '角色' }).card;
  }
  const { schema, taskName } = createFreeGenerationConfig(input.schema);
  const { data } = parseStructuredJsonWithSchema(text, schema, { taskName });
  return validateFreeOutput({
    schemaId: input.schema, data: sanitizeFreeCard(input.schema, data, timestamp),
  }) as Record<string, unknown>;
}

function ensureActive(signal: AbortSignal) {
  if (signal.aborted) throw new DOMException('已停止生成。', 'AbortError');
}

export async function generateFree(
  input: FreeInput, profile: DirectProfile, signal: AbortSignal, onText: (text: string) => void,
  onWait?: (notice: string) => void,
): Promise<FreeResult> {
  ensureActive(signal);
  const snapshot = { ...input };
  const messages = messagesFor(snapshot);
  const execution = isLoopbackHost(new URL(profile.baseUrl).hostname) ? 'direct-local' : 'direct-remote';
  const request = JSON.stringify({ model: profile.model, stream: true, messages });
  if (new TextEncoder().encode(request).byteLength > 1024 * 1024) {
    throw new MobileError('提示词、附件与格式说明合计超过 1 MiB，请缩短输入。');
  }
  let received = '';
  const text = await generateDirect(messages, signal, chunk => {
    if (!signal.aborted) {
      received += chunk;
      onText(received);
    }
  }, { id: profile.id }, { onWait });
  ensureActive(signal);
  if (text !== received) onText(text);

  const now = new Date().toISOString();
  const scenario = snapshot.schema === 'scenario' || snapshot.schema === 'general-scenario';
  try {
    const data: Record<string, unknown> = parseCard(snapshot, text, now);
    const title = data[scenario ? 'title' : snapshot.schema === 'magical-girl' ? 'codename' : 'name'];
    if (typeof title !== 'string' || !title.trim() || (typeof data.content === 'string' && !data.content.trim())) {
      throw new Error();
    }
    const digest = await digestLocalCardPayloadV1(data);
    const record = LocalCardRecordV1Schema.parse({
      id: deriveLocalDataCardIdV1(digest), schemaVersion: 1, storageLocation: 'local', data, contentDigest: digest,
      cardType: scenario ? 'scenario' : 'character', title, createdAt: now, updatedAt: now,
      provenance: { kind: 'unsigned', execution },
    });
    ensureActive(signal);
    return { record, schema: snapshot.schema, byteLength: new TextEncoder().encode(JSON.stringify(record)).byteLength };
  } catch {
    ensureActive(signal);
    throw new MobileError('返回内容未能通过所选模板的本地校验。已保留原文，没有保存卡片或再次请求。');
  }
}

export async function saveFreeResult(result: FreeResult) {
  if (result.byteLength > MAX_CARD_BYTES) throw new MobileError('这张卡超过 1 MiB，请改用导出 JSON。');
  const outcome = await cardRepository.putIfAbsent(result.record);
  if ('written' in outcome) return '已保存到本地卡库。';
  const existing = await cardRepository.get(result.record.id);
  if (existing?.deletedAt) throw new MobileError('相同内容已在回收站，请在本地库恢复。');
  if (!existing || existing.contentDigest !== result.record.contentDigest) {
    throw new MobileError('同 ID 的记录无法核对，已保留本机版本。');
  }
  return '本机已有相同内容，已保留原卡。';
}

export async function exportFreeResult(result: FreeResult) {
  await download(buildSafeFileName(result.record.title, 'json'), JSON.stringify(result.record.data, null, 2), 'application/json');
}
