import { SafeJsonValueSchema } from '@mahoshojo/contracts/json-value';
import { inferDataCardTemplate } from '@mahoshojo/domain/data-cards';
import { parseDataCardByTemplate } from '@mahoshojo/domain/data-card-schemas';
import { collectLocalLibraryArchive, localLibraryRecordBytes } from '@mahoshojo/local-library/archive-export';
import {
  applyLocalLibraryArchiveImport, inspectLocalLibraryArchive, LocalLibraryArchiveImportError,
  type LocalLibraryArchiveImportPlan, type LocalLibraryArchiveImportTarget,
} from '@mahoshojo/local-library/archive-import';
import { LocalLibraryArchiveTooLargeError, packLocalLibraryArchive } from '@mahoshojo/local-library/archive-pack';
import { sha256DigestOfBytes, stripLocalCardTransportMeta } from '@mahoshojo/local-library/digest';
import { saveImportedUnsignedCard } from '@mahoshojo/local-library/imported-unsigned-card';
import type { LocalCardRecordV1 } from '@mahoshojo/local-library/record';
import type { CardRepository } from '@mahoshojo/local-library/repository';
import type { LocalArchiveHost } from '@mahoshojo/ui-web/local-archive';

import { MobileError } from './bridge';
import { checkedCard } from './cards';
import { exportFile, MAX_FILE_BYTES } from './files';

export const MAX_CARD_BYTES = 1024 * 1024;
const archiveLimits = { maxTotalBytes: MAX_FILE_BYTES, maxManifestBytes: MAX_FILE_BYTES };
const archiveTooLarge = '归档文件与解压后的总量都不能超过 8 MiB。';
const cardTooLarge = '单张数据卡含记录信息不能超过 1 MiB。';
const webPackageMessage = '归档包含 Web 包。手机版目前只支持数据卡，已拒绝整包导入。请在桌面端或网页版打开。';

export function describeLibraryError(error: unknown) {
  if (error instanceof MobileError) return error.message;
  if (error instanceof LocalLibraryArchiveTooLargeError) return archiveTooLarge;
  if (error instanceof LocalLibraryArchiveImportError) {
    switch (error.code) {
      case 'archive-budget-exceeded': return archiveTooLarge;
      case 'archive-manifest-invalid': return '归档清单无效。请确认文件为 V2 格式，卡片 ID 和路径均无重复。';
      case 'archive-package-mismatch': return webPackageMessage;
      case 'archive-entry-corrupt': return '归档内的文件大小或摘要与清单不符，请重新导出原件。';
      default: return '无法读取此归档。请检查文件是否完整，并确认它是本地库 V2 归档。';
    }
  }
  return '未能完成本地库操作，请检查文件和设备存储后重试。';
}

export async function readLibraryFile(file: File, maxBytes: number) {
  if (file.size > maxBytes) throw new MobileError(maxBytes === MAX_CARD_BYTES ? cardTooLarge : archiveTooLarge);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.byteLength !== file.size) throw new MobileError('文件读取不完整，请重新选择。');
  return bytes;
}

const rejectPackage = async (): Promise<never> => { throw new MobileError(webPackageMessage); };
const packages: LocalLibraryArchiveImportTarget['packages'] = {
  list: async () => ({ items: [] }), get: rejectPackage, readArchive: rejectPackage,
  put: rejectPackage, putIfAbsent: rejectPackage, delete: rejectPackage, restore: rejectPackage, purge: rejectPackage,
};

// 预检用的仓储没有设备写权限。普通 JSON 和归档均经过与实际入库相同的记录校验。
function previewStore(onCard?: (card: LocalCardRecordV1) => void): CardRepository {
  const unsupported = async (): Promise<never> => { throw new MobileError('预检不能修改本机记录。'); };
  return {
    get: unsupported, list: unsupported, put: unsupported, delete: unsupported, restore: unsupported,
    async putIfAbsent(value) {
      const card = await checkedCard(value);
      if (localLibraryRecordBytes(card).byteLength > MAX_CARD_BYTES) throw new MobileError(cardTooLarge);
      onCard?.(card);
      return { written: true };
    },
  };
}

export async function inspectJsonCard(bytes: Uint8Array): Promise<LocalCardRecordV1> {
  if (bytes.byteLength > MAX_CARD_BYTES) throw new MobileError(cardTooLarge);
  try {
    const raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    const data = stripLocalCardTransportMeta(SafeJsonValueSchema.parse(raw));
    const template = inferDataCardTemplate(data);
    if (template === 'unknown') throw new Error();
    const parsed = parseDataCardByTemplate(template, data);
    const scenario = template === 'scenario' || template === 'general-scenario';
    const title = parsed[scenario ? 'title' : template === 'magical-girl' ? 'codename' : 'name'];
    if (typeof title !== 'string' || !title.trim()) throw new Error();
    const preview: LocalCardRecordV1[] = [];
    await saveImportedUnsignedCard(previewStore(card => preview.push(card)), data, title, scenario ? 'scenario' : 'character');
    return preview[0];
  } catch (error) {
    if (error instanceof MobileError) throw error;
    throw new MobileError('无法识别数据卡，请选择一张完整的角色或情景 JSON 文件。');
  }
}

export function createMobileArchiveHost(
  cards: CardRepository,
  pick: LocalArchiveHost['pickArchiveBytes'],
  setBusy: (busy: boolean) => void,
  reload: () => void,
): LocalArchiveHost {
  const inspected = new WeakMap<LocalLibraryArchiveImportPlan, string>();
  const run = async <T>(task: () => Promise<T>): Promise<T> => {
    setBusy(true);
    try { return await task(); } finally { setBusy(false); }
  };

  return {
    describeError: describeLibraryError,
    async probeStorage() {
      await cards.list({ limit: 1 });
      return null;
    },
    runExport: progress => run(async () => {
      progress?.({ kind: 'indeterminate' });
      let total = 0;
      const collected = await collectLocalLibraryArchive({
        async listCards(cursor) {
          const page = await cards.list({ cursor, includeDeleted: true, limit: 20 });
          for (const record of page.items) {
            const length = localLibraryRecordBytes(record).byteLength;
            if (length > MAX_CARD_BYTES) throw new MobileError(cardTooLarge);
            total += length;
            if (total > MAX_FILE_BYTES) throw new MobileError(archiveTooLarge);
          }
          return page;
        },
        listWebPackages: async () => ({ items: [] }),
        readWebPackageArchive: rejectPackage,
      });
      const packed = await packLocalLibraryArchive(collected.manifest, collected.read, {
        maxTotalBytes: MAX_FILE_BYTES, maxOutputBytes: MAX_FILE_BYTES,
      });
      const location = 'mahoshojo-cards-' + collected.manifest.exportedAt.slice(0, 10) + '.zip';
      if (!await exportFile(location, packed.bytes, 'application/zip')) {
        throw new MobileError('未保存归档，导出已取消或未完成。');
      }
      return { location: '系统所选位置', byteLength: packed.bytes.byteLength, entryCount: collected.manifest.cards.length };
    }),
    pickArchiveBytes: () => run(pick),
    inspectArchive: archive => run(async () => {
      if (archive.byteLength > MAX_FILE_BYTES) throw new MobileError(archiveTooLarge);
      const plan = await inspectLocalLibraryArchive({ cards, packages }, archive, archiveLimits);
      if (plan.manifest.webPackages.length) throw new MobileError(webPackageMessage);
      if (plan.manifest.cards.some(card => card.byteLength > MAX_CARD_BYTES)) throw new MobileError(cardTooLarge);
      // 共源预检核对条目 checksum 与清单。再验证 data 本身的内容摘要，坏卡不能让整包只写入前半段。
      const preview = await applyLocalLibraryArchiveImport({ cards: previewStore(), packages }, archive, plan, archiveLimits);
      if (preview.failed.length || preview.succeededCardIds.length !== plan.summary.cardCount) {
        throw new MobileError('卡片内容摘要或记录大小无效，未写入任何卡片。');
      }
      inspected.set(plan, await sha256DigestOfBytes(archive));
      return plan;
    }),
    applyArchive: (archive, plan) => run(async () => {
      if (archive.byteLength > MAX_FILE_BYTES || inspected.get(plan) !== await sha256DigestOfBytes(archive)) {
        throw new MobileError('文件与预检结果不符，请重新选择归档。');
      }
      try {
        const report = await applyLocalLibraryArchiveImport({ cards, packages }, archive, plan, archiveLimits);
        inspected.delete(plan);
        return report;
      } finally { reload(); }
    }),
  };
}
