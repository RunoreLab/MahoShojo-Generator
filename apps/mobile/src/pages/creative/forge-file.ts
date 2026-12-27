import { SafeJsonValueSchema } from '@mahoshojo/contracts/json-value';
import {
  parseGameCardForgeImport, serializeGameCardForgeDocument, type GameCardForgeRuntimeState,
} from '@mahoshojo/domain/card-forge-document';
import { RARITY_COLORS } from '@mahoshojo/domain/game-card-presentation';
import { decodeBase64ToBytes } from '@mahoshojo/domain/tavern-card/base64';
import { assertLocalImageDimensions, inspectLocalImageRaster } from '@mahoshojo/local-library/image-assets';
import { capturePngBlob, DENY_SNAPDOM_MEDIA, getSafeDpr } from '@mahoshojo/ui-web/client';
import { validateLocalImageDecode } from '@mahoshojo/ui-web/local-images/browser-image';
import { toBase64 } from '../../platform/files';
import { checkExportSize, MAX_EXPORT_BYTES } from './ports';

export function createForgeCard() {
  return parseGameCardForgeImport({
    cardName: '未命名卡牌', cardType: 'character', element: 'neutral', rarity: 'common',
    cost: 1, attack: 1, defense: 0, hp: 3, effects: [], traits: [],
    flavorText: '', powerLevel: '', description: '', themeColor: RARITY_COLORS.common.primary,
  });
}

export function formatForgeCard(state: GameCardForgeRuntimeState) {
  if (!SafeJsonValueSchema.safeParse(state).success) throw new Error('卡面结构超过安全上限，无法导出可继续编辑的存档。');
  const text = serializeGameCardForgeDocument({ ...state, imageDataUrl: state.imageUrl });
  checkExportSize(new TextEncoder().encode(text).length);
  return text;
}

// 原图作为 Base64 嵌入可继续编辑的存档。先拒绝仅图片就无法往返的文件。
function checkImageSize(size: number) {
  if (Math.ceil(size / 3) * 4 >= MAX_EXPORT_BYTES) throw new Error('插图编码后超过存档容量，请选择小于 6 MiB 的图片。');
}

async function imageUrl(bytes: Uint8Array, expectedType?: string) {
  checkImageSize(bytes.byteLength);
  const { mimeType } = inspectLocalImageRaster(bytes);
  if (expectedType && mimeType !== expectedType) throw new Error('插图格式与文件内容不符。');
  await validateLocalImageDecode(bytes);
  return 'data:' + mimeType + ';base64,' + toBase64(bytes);
}

type InputFile = Pick<File, 'size' | 'arrayBuffer'>;
export async function readForgeImage(file: InputFile) {
  checkImageSize(file.size);
  return imageUrl(new Uint8Array(await file.arrayBuffer()));
}

export async function readForgeDocument(file: InputFile) {
  if (file.size > MAX_EXPORT_BYTES) throw new Error('请选择不超过 8 MiB 的工坊 JSON。');
  const original = new Uint8Array(await file.arrayBuffer());
  checkExportSize(original.byteLength);
  let json: unknown;
  try { json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(original)); }
  catch { throw new Error('无法读取 UTF-8 JSON，请检查文件内容。'); }
  const safe = SafeJsonValueSchema.safeParse(json);
  if (!safe.success) throw new Error('JSON 结构过于复杂或含有不安全的字段。');
  const state = parseGameCardForgeImport(safe.data);
  const warnings: string[] = [];
  if (!/^#[a-f0-9]{6}$/i.test(state.faceData.themeColor)) {
    state.faceData.themeColor = RARITY_COLORS[state.faceData.rarity].primary;
    warnings.push('主题色无效，当前卡面使用稀有度默认色。');
  }
  const url = state.imageUrl;
  if (url) {
    const header = /^data:(image\/(?:png|jpeg|webp));base64,/i.exec(url);
    // 旧元数据可以含外链，工坊存档也允许任意 image/*。两者均不能直接进入 WebView。
    if (header) {
      state.imageUrl = await imageUrl(decodeBase64ToBytes(url.slice(header[0].length)), header[1].toLowerCase());
    } else {
      state.imageUrl = null;
      state.imageSource = null;
      warnings.push('未载入外链或不受支持的插图，可重新选择本地静态图片。');
    }
  }
  return { state, original, warning: warnings.join(' ') };
}

export const captureForgeImage: typeof capturePngBlob = (element, options) => {
  const bounds = element.getBoundingClientRect();
  const dprMax = Math.min(2, options?.dprMax ?? 2);
  const factor = (options?.scale ?? 1) * getSafeDpr(dprMax);
  assertLocalImageDimensions(
    Math.ceil(Math.max(bounds.width, element.scrollWidth) * factor),
    Math.ceil(Math.max(bounds.height, element.scrollHeight) * factor),
  );
  return capturePngBlob(element, { ...options, dprMax, mediaAdapter: DENY_SNAPDOM_MEDIA });
};
