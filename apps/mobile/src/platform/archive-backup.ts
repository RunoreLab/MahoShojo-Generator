import { localLibraryArchiveStem } from '@mahoshojo/local-library/archive';
import { collectLocalLibraryArchive, localLibraryRecordBytes } from '@mahoshojo/local-library/archive-export';
import { packLocalLibraryArchive } from '@mahoshojo/local-library/archive-pack';
import { sha256DigestOfBytes } from '@mahoshojo/local-library/digest';
import type { LocalCardRecordV1 } from '@mahoshojo/local-library/record';
import type { CardRepository } from '@mahoshojo/local-library/repository';
import type { ArchiveExportOutcome } from '@mahoshojo/ui-web/local-archive';
import { MobileError } from './bridge';
import { exportFile, MAX_FILE_BYTES } from './files';

export const MAX_CARD_BYTES = 1024 * 1024;
const PAGE_SIZE = 20;
const MAX_PART_CARDS = 1024;
const encoder = new TextEncoder();
const changed = '备份期间卡库内容有变化，请重新导出。';

export type BackupProgress =
  | { phase: 'planning'; scanned: number }
  | { phase: 'packing' | 'saving'; part: number; parts: number; saved: number; cards: number; total: number };

export async function* cardPages(cards: CardRepository, signal?: AbortSignal) {
  let cursor: string | undefined;
  // 用间隔倍增的检查点识别重复游标，不为整个卡库保留游标集合。
  let checkpoint: string | undefined;
  let span = 1;
  let distance = 0;
  do {
    signal?.throwIfAborted();
    const page = await cards.list({ cursor, includeDeleted: true, limit: PAGE_SIZE });
    signal?.throwIfAborted();
    const next = page.nextCursor;
    if (page.items.length > PAGE_SIZE || (next !== undefined &&
      (!page.items.length || next === cursor || next === checkpoint))) {
      throw new MobileError('本地卡库分页异常，已停止读取。');
    }
    yield page.items;
    cursor = next;
    if (++distance === span) {
      checkpoint = next;
      span *= 2;
      distance = 0;
    }
  } while (cursor !== undefined);
}

type Inventory = { parts: number; count: number; digest: string };

// 两趟都只保留当前一份及一个分页。第一趟确定文件总数，第二趟逐个写入；滚动摘要核对两趟的原始记录，包含墓碑。
async function scan(
  cards: CardRepository, signal: AbortSignal,
  onPart: (items: LocalCardRecordV1[], index: number) => Promise<void>,
  onCount?: (count: number) => void,
): Promise<Inventory> {
  let items: LocalCardRecordV1[] = [];
  const stems = new Set<string>();
  let bytes = 0;
  let count = 0;
  let parts = 0;
  let digest = '';
  for await (const page of cardPages(cards, signal)) {
    digest = await sha256DigestOfBytes(encoder.encode(digest + JSON.stringify(page)));
    for (const record of page) {
      signal.throwIfAborted();
      const size = localLibraryRecordBytes(record).byteLength;
      if (size > MAX_CARD_BYTES) throw new MobileError('单张数据卡含记录信息不能超过 1 MiB。');
      // 给清单条目、ZIP 头和压缩开销留空间。最终以打包器的输入和实际输出两道 8 MiB 限制为准。
      const cost = size + encoder.encode(JSON.stringify(record.id)).byteLength + 1024;
      const stem = localLibraryArchiveStem(record.id);
      if (items.length === MAX_PART_CARDS || bytes + cost > MAX_FILE_BYTES - 128 * 1024 || stems.has(stem)) {
        // 旧卡 ID 归一化后可能产生相同路径；分到不同文件，保留原始 ID。
        await onPart(items, ++parts);
        signal.throwIfAborted();
        items = [];
        stems.clear();
        bytes = 0;
      }
      stems.add(stem);
      items.push(record);
      bytes += cost;
      count++;
    }
    onCount?.(count);
  }
  signal.throwIfAborted();
  if (items.length || !parts) await onPart(items, ++parts);
  return { parts, count, digest };
}

async function packPart(items: LocalCardRecordV1[], signal: AbortSignal) {
  const collected = await collectLocalLibraryArchive({
    listCards: async () => ({ items }),
    listWebPackages: async () => ({ items: [] }),
    readWebPackageArchive: async () => { throw new MobileError('卡片备份不包含 Web 包。'); },
  });
  signal.throwIfAborted();
  return packLocalLibraryArchive(collected.manifest, path => {
    signal.throwIfAborted();
    return collected.read(path);
  }, { maxTotalBytes: MAX_FILE_BYTES, maxOutputBytes: MAX_FILE_BYTES });
}

export async function backupCards(
  cards: CardRepository, signal: AbortSignal, notify: (progress: BackupProgress) => void,
): Promise<ArchiveExportOutcome> {
  let saved = 0;
  let written = 0;
  let byteLength = 0;
  let planned: Inventory | undefined;
  try {
    notify({ phase: 'planning', scanned: 0 });
    const plan = await scan(cards, signal, async () => {}, scanned => notify({ phase: 'planning', scanned }));
    planned = plan;
    const prefix = 'mahoshojo-cards-' + new Date().toISOString().replace(/[-:.]/g, '');
    const actual = await scan(cards, signal, async (items, part) => {
      const progress = { part, parts: plan.parts, saved, cards: written, total: plan.count };
      if (part > plan.parts || written + items.length > plan.count) throw new MobileError(changed);
      notify({ ...progress, phase: 'packing' });
      signal.throwIfAborted();
      const packed = await packPart(items, signal);
      const suffix = plan.parts > 1 ? '-part-' + String(part).padStart(String(plan.parts).length, '0') + '-of-' + plan.parts : '';
      notify({ ...progress, phase: 'saving' });
      signal.throwIfAborted();
      if (!await exportFile(prefix + suffix + '.zip', packed.bytes, 'application/zip')) {
        throw new MobileError('未保存归档，导出已取消或未完成。');
      }
      saved++;
      written += items.length;
      byteLength += packed.bytes.byteLength;
      signal.throwIfAborted();
    });
    if (actual.digest !== plan.digest || saved !== plan.parts || written !== plan.count) throw new MobileError(changed);
    return {
      location: plan.parts === 1 ? '系统所选位置' : '系统所选位置（共 ' + saved + ' 份，请保留全部文件）',
      byteLength, entryCount: written,
    };
  } catch (cause) {
    const reason = signal.aborted ? '已停止导出。'
      : cause instanceof MobileError ? cause.message : '无法确认导出结果，请检查卡库和系统文件。';
    const detail = planned ? ' 已确认保存 ' + saved + '/' + planned.parts + ' 份，共 ' + written + ' 张卡。' : '';
    throw new MobileError(reason + detail + '本次备份未完成。');
  }
}
