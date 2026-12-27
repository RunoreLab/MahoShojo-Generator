import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { unzipSync, zipSync } from 'fflate';
import { digestWebPackageBytes, packWebPackageZip, verifyWebPackage } from '@mahoshojo/web-package';
import { deriveLocalWebPackageId, type LocalWebPackageRecordV1 } from '@mahoshojo/local-library/web-package-record';
import { LOCAL_LIBRARY_ARCHIVE_MANIFEST_PATH } from '@mahoshojo/local-library/archive';
import { collectLocalLibraryArchive } from '@mahoshojo/local-library/archive-export';
import { packLocalLibraryArchive } from '@mahoshojo/local-library/archive-pack';
import type { LocalCardRecordV1 } from '@mahoshojo/local-library/record';
import type { CardRepository } from '@mahoshojo/local-library/repository';
import {
  createMobileArchiveHost, describeLibraryError, inspectJsonCard, MAX_CARD_BYTES, readLibraryFile, STALE_IMPORT, type BackupProgress,
} from '../src/platform/archive';
import * as files from '../src/platform/files';
import * as bridge from '../src/platform/bridge';
import { cardRepository } from '../src/platform/cards';
import LocalLibrary from '../src/pages/LocalLibrary';

const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const character = (name = '青岚') => inspectJsonCard(encode({ name, content: '守护海边灯塔。' }));

function library(
  initial: LocalCardRecordV1[] = [],
  onBackup?: (progress: BackupProgress | null) => void,
  pageSize = 20,
) {
  const rows = new Map(initial.map(row => [row.id, row]));
  const repository: CardRepository = {
    async get(id) { return rows.get(id) ?? null; },
    async list({ includeDeleted, limit, cursor }) {
      const all = Array.from(rows.values()).filter(row => includeDeleted || !row.deletedAt);
      const start = Number(cursor ?? 0);
      const items = all.slice(start, start + Math.min(limit, pageSize));
      const next = start + items.length;
      return { items, ...(next < all.length ? { nextCursor: String(next) } : {}) };
    },
    async putIfAbsent(row) {
      if (rows.has(row.id)) return { alreadyPresent: true };
      rows.set(row.id, row);
      return { written: true };
    },
    put: vi.fn(), delete: vi.fn(), restore: vi.fn(),
  };
  const reload = vi.fn();
  const busy = vi.fn();
  const host = createMobileArchiveHost(repository, async () => null, busy, reload, onBackup);
  return { host, rows, repository, reload, busy };
}

async function pack(items: LocalCardRecordV1[]) {
  const { manifest, read } = await collectLocalLibraryArchive({
    listCards: async () => ({ items }),
    listWebPackages: async () => ({ items: [] }),
    readWebPackageArchive: async () => { throw new Error(); },
  });
  return (await packLocalLibraryArchive(manifest, read)).bytes;
}

afterEach(() => { vi.restoreAllMocks(); });

describe('手机端单卡预检', () => {
  it.each([
    [{ name: '茉莉', content: '花园' }, 'character', '茉莉'],
    [{ codename: '落星', magicConstruct: { name: '法杖' } }, 'character', '落星'],
    [{ name: '渡鸦', coreEmotion: '期待' }, 'character', '渡鸦'],
    [{ templateId: '通用情景', name: '旧版情景', content: '夜晚' }, 'scenario', '旧版情景'],
    [{ title: '回声', elements: { scene: { time: '晨' } } }, 'scenario', '回声'],
  ])('通过共享模板解析 %j', async (input, cardType, title) => {
    const record = await inspectJsonCard(encode(input));
    expect(record).toMatchObject({ cardType, title, provenance: { kind: 'unsigned', execution: 'imported' } });
  });

  it('忽略线上标识和来源声明，同内容得到相同本地 ID', async () => {
    const data = { name: '星', content: '夜空', signature: 'not-verified' };
    const copied = await inspectJsonCard(encode({ ...data, _cardId: 'outside', _storageLocation: 'cloud' }));
    expect(copied.id).toBe((await inspectJsonCard(encode(data))).id);
    expect(copied.provenance.kind).toBe('unsigned');
    expect(copied.data).toEqual(data);
  });

  it('拒绝错误类型、危险键、非 UTF-8、过大文件和封装后超限的卡片', async () => {
    for (const value of [encode({ name: '空卡' }), encode({ name: 'a', content: {}, templateId: '通用角色' }),
      encode({ name: 'b', content: 'text', extra: { constructor: {} } }), Uint8Array.of(255)]) {
      await expect(inspectJsonCard(value)).rejects.toThrow('无法识别');
    }
    await expect(inspectJsonCard(new Uint8Array(MAX_CARD_BYTES + 1))).rejects.toThrow('1 MiB');
    await expect(inspectJsonCard(encode({ name: 'a', content: 'a'.repeat(MAX_CARD_BYTES - 80) }))).rejects.toThrow('1 MiB');
    const file = new File(['abc'], 'input.zip');
    vi.spyOn(file, 'arrayBuffer').mockResolvedValue(new ArrayBuffer(1));
    await expect(readLibraryFile(file, files.MAX_FILE_BYTES)).rejects.toThrow('不完整');
  });
});

describe('手机端卡片归档 V2', () => {
  it('共源卡库入口展示回收站及单卡、整包操作，避免声称支持 Web 包和图片库', () => {
    const html = renderToStaticMarkup(createElement(LocalLibrary));
    for (const label of ['选择 JSON 文件', '回收站', '选择归档文件', 'archive-export-start', '8 MiB', '1 MiB', '逐份选择文件']) {
      expect(html).toContain(label);
    }
    expect(html).not.toContain('图片库的单图导出');
    expect(html).not.toContain('卡片与 Web 包归档');
    expect(html).not.toContain('archive-import-confirm');
  });

  it('设备仓储保留旧版卡片 ID，将归档中声称的官方签名降级为未验证', async () => {
    const signed: LocalCardRecordV1 = {
      ...await character(), id: 'old-record-id', provenance: { kind: 'official-signed', signature: 'untrusted' },
    };
    const bytes = await pack([signed]);
    const mobile = vi.spyOn(bridge, 'mobile').mockResolvedValueOnce({ items: [] })
      .mockResolvedValueOnce({ items: [] }).mockResolvedValueOnce({ written: true });
    const host = createMobileArchiveHost(cardRepository, async () => null, vi.fn(), vi.fn());
    const plan = await host.inspectArchive(bytes);
    expect(mobile).toHaveBeenCalledTimes(1);
    expect(mobile.mock.calls[0][0]).toBe('cardList');
    expect((await host.applyArchive(bytes, plan)).succeededCardIds).toEqual([signed.id]);
    expect(mobile).toHaveBeenCalledTimes(3);
    expect(mobile.mock.calls[1][0]).toBe('cardList');
    const [operation, input] = mobile.mock.calls[2];
    expect(operation).toBe('cardInsert');
    expect(JSON.parse((input as { record: string }).record)).toMatchObject({
      id: signed.id, provenance: { kind: 'signature-unverified', signature: 'untrusted' },
    });
  });

  it('必须等系统保存完成才显示导出成功。归档包含墓碑，预检不写入，确认后保留本机版本', async () => {
    const first = await character();
    const deleted = { ...await character('已删除'), deletedAt: new Date().toISOString() };
    const save = vi.spyOn(files, 'exportFile').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const source = library([first, deleted]);
    await expect(source.host.runExport()).rejects.toThrow('未保存归档');
    expect(source.busy).toHaveBeenLastCalledWith(false);
    const result = await source.host.runExport();
    const [fileName, bytes, mime] = save.mock.calls[1];
    expect(fileName.endsWith('.zip')).toBe(true);
    expect(result).toEqual({ location: '系统所选位置', entryCount: 2, byteLength: bytes.length });
    expect(mime).toBe('application/zip');
    const local = { ...first, title: '本机版本', deletedAt: new Date().toISOString() };
    const target = library([local]);
    const plan = await target.host.inspectArchive(bytes);
    expect(plan.summary).toMatchObject({ formatVersion: 2, cardCount: 2, webPackageCount: 0 });
    expect(plan.existingCardIds).toEqual([first.id]);
    expect(target.rows.size).toBe(1);
    const report = await target.host.applyArchive(bytes, plan);
    expect(report.succeededCardIds).toEqual([deleted.id]);
    expect(report.skipped).toEqual([{ id: first.id, kind: 'card', reason: 'already-present' }]);
    expect(target.rows.get(first.id)).toEqual(local);
    expect(target.rows.get(deleted.id)).toEqual(deleted);
    expect(target.reload).toHaveBeenCalledOnce();
    await expect(target.host.applyArchive(bytes, plan)).rejects.toThrow('预检结果');
  });

  it('拒绝真实的卡片与 Web 包混合归档，所有已有数据保持原状', async () => {
    const content = new TextEncoder().encode('<!doctype html><title>本地测试</title>');
    const pkg = await verifyWebPackage({
      format: 'mahoshojo-web-package', formatVersion: 1, id: 'local.mobile-test', version: '1.0.0',
      name: '测试包', entry: 'index.html', generation: { target: 'index.html', mediaType: 'text/html', mode: 'replace' },
      files: [{ path: 'index.html', mediaType: 'text/html', size: content.length, digest: await digestWebPackageBytes(content) }],
    }, [{ path: 'index.html', bytes: content }]);
    const zip = await packWebPackageZip(pkg);
    const now = new Date().toISOString();
    const record: LocalWebPackageRecordV1 = {
      id: deriveLocalWebPackageId(pkg.ref.digest), schemaVersion: 1, storageLocation: 'local', entityKind: 'web-package',
      title: pkg.manifest.name, summary: pkg.ref.id, ref: pkg.ref, manifest: pkg.manifest, contentDigest: pkg.ref.digest,
      archiveByteLength: zip.length, provenance: { kind: 'unsigned', execution: 'imported' }, createdAt: now, updatedAt: now,
    };
    const { manifest, read } = await collectLocalLibraryArchive({
      listCards: async () => ({ items: [await character()] }),
      listWebPackages: async () => ({ items: [record] }),
      readWebPackageArchive: async () => zip,
    });
    const { bytes } = await packLocalLibraryArchive(manifest, read);
    const before = await character('本机原卡');
    const target = library([before]);
    await expect(target.host.inspectArchive(bytes)).rejects.toThrow(/Web 包.*整包/);
    expect(Array.from(target.rows.values())).toEqual([before]);
  });

  it('拒绝清单内重复 ID 和校验和不符的条目', async () => {
    const target = library();
    const entries = unzipSync(await pack([await character(), await character('乙')]));
    const manifest = JSON.parse(new TextDecoder().decode(entries[LOCAL_LIBRARY_ARCHIVE_MANIFEST_PATH]));
    manifest.cards[1].cardId = manifest.cards[0].cardId;
    const duplicate = zipSync({ ...entries, [LOCAL_LIBRARY_ARCHIVE_MANIFEST_PATH]: encode(manifest) });
    await expect(target.host.inspectArchive(duplicate)).rejects.toMatchObject({ code: 'archive-manifest-invalid' });
    entries[manifest.cards[0].path][5] ^= 1;
    await expect(target.host.inspectArchive(zipSync(entries))).rejects.toMatchObject({ code: 'archive-entry-corrupt' });
    expect(target.rows.size).toBe(0);
  });

  it('记录 checksum 正确但正文摘要错误也应整包拒绝，不能写入前面的好卡', async () => {
    const target = library();
    const bytes = await pack([await character(), { ...await character('乙'), data: { name: '篡改后' } }]);
    await expect(target.host.inspectArchive(bytes)).rejects.toThrow('摘要');
    expect(target.rows.size).toBe(0);
  });

  it('确认时拒绝替换预检文件或使用已经过期的冲突数量', async () => {
    const card = await character();
    const bytes = await pack([card]);
    const target = library();
    const plan = await target.host.inspectArchive(bytes);
    const changed = bytes.slice();
    changed[changed.length - 1] ^= 1;
    await expect(target.host.applyArchive(changed, plan)).rejects.toThrow('预检结果');
    expect(target.rows.size).toBe(0);
    target.rows.set(card.id, { ...card, title: '刚导入的版本' });
    await expect(target.host.applyArchive(bytes, plan)).rejects.toThrow(STALE_IMPORT);
    expect(target.rows.get(card.id)?.title).toBe('刚导入的版本');
    const updated = await target.host.inspectArchive(bytes);
    expect((await target.host.applyArchive(bytes, updated)).skipped).toHaveLength(1);
  });

  it('分别限制 ZIP、解压总量和单条记录，单条超限时不打开文件保存器', async () => {
    const { host } = library();
    await expect(host.inspectArchive(new Uint8Array(files.MAX_FILE_BYTES + 1))).rejects.toThrow('8 MiB');
    const large = { ...await character(), data: 'a'.repeat(MAX_CARD_BYTES) };
    await expect(host.inspectArchive(await pack([large]))).rejects.toThrow('1 MiB');
    const many = Array.from({ length: 9 }, (_, i) => ({ ...large, id: 'row-' + i, data: 'a'.repeat(990_000) }));
    const compressed = await pack(many);
    expect(compressed.length).toBeLessThan(files.MAX_FILE_BYTES);
    const cause = await host.inspectArchive(compressed).catch(error => error);
    expect(describeLibraryError(cause)).toContain('8 MiB');
    const save = vi.spyOn(files, 'exportFile').mockResolvedValue(true);
    await expect(library([large]).host.runExport()).rejects.toThrow('1 MiB');
    expect(save).not.toHaveBeenCalled();
  });
  it('预检命中墓碑后彻底删除，不会按旧计划恢复该卡或部分写入其他卡', async () => {
    const a = await character('甲');
    const b = await character('乙');
    const bytes = await pack([a, b]);
    const target = library([{ ...a, deletedAt: a.updatedAt }]);
    const plan = await target.host.inspectArchive(bytes);
    expect(plan.existingCardIds).toEqual([a.id]);
    target.rows.delete(a.id);
    await expect(target.host.applyArchive(bytes, plan)).rejects.toThrow(STALE_IMPORT);
    expect(target.rows.size).toBe(0);
    const fresh = await target.host.inspectArchive(bytes);
    expect((await target.host.applyArchive(bytes, fresh)).succeededCardIds).toHaveLength(2);
  });

  it('无关卡片变化不阻止导入，预检后并发插入仍以原子写入结果为准', async () => {
    const card = await character();
    const bytes = await pack([card]);
    const target = library();
    const plan = await target.host.inspectArchive(bytes);
    const other = await character('不在归档中');
    target.rows.set(other.id, other);
    const insert = target.repository.putIfAbsent;
    target.repository.putIfAbsent = async row => {
      target.rows.set(row.id, { ...row, title: '刚刚保存' });
      return insert(row);
    };
    expect((await target.host.applyArchive(bytes, plan)).skipped).toHaveLength(1);
    expect(target.rows.get(card.id)?.title).toBe('刚刚保存');
  });
});

describe('移动端分包备份', () => {
  it('超过 8 MiB 的卡库分页导出，文件均可独立恢复，包含各包的回收站记录', async () => {
    const card = await inspectJsonCard(encode({ name: '大卡', content: '甲'.repeat(323000) }));
    const items = Array.from({ length: 11 }, (_, i) => ({
      ...card, id: 'legacy-' + i, title: '第' + i + '张', ...(i % 4 === 0 ? { deletedAt: card.updatedAt } : {}),
    }));
    const progress = vi.fn();
    const source = library(items, progress, 3);
    const list = vi.spyOn(source.repository, 'list');
    const save = vi.spyOn(files, 'exportFile').mockResolvedValue(true);
    const result = await source.host.runExport();
    expect(list.mock.calls.length).toBe(8);
    expect(list.mock.calls.every(([query]) => query.includeDeleted && query.limit <= 20)).toBe(true);
    expect(save).toHaveBeenCalledTimes(2);
    expect(result.entryCount).toBe(items.length);
    expect(result.byteLength).toBe(save.mock.calls.reduce((total, [, bytes]) => total + bytes.byteLength, 0));
    expect(result.location).toContain('共 2 份');
    expect(progress).toHaveBeenCalledWith(expect.objectContaining({ phase: 'saving', saved: 1, part: 2, parts: 2 }));
    expect(progress).toHaveBeenLastCalledWith(null);
    const restored = library();
    for (const [index, [name, bytes, mime]] of save.mock.calls.entries()) {
      expect(name).toMatch(new RegExp('-part-' + (index + 1) + '-of-2[.]zip$'));
      expect(mime).toBe('application/zip');
      expect(bytes.byteLength).toBeLessThanOrEqual(files.MAX_FILE_BYTES);
      const plan = await restored.host.inspectArchive(bytes);
      expect(plan.summary.webPackageCount).toBe(0);
      const report = await restored.host.applyArchive(bytes, plan);
      expect(report.failed).toEqual([]);
      expect(report.skipped).toEqual([]);
    }
    expect(restored.rows).toEqual(source.rows);
  });

  it('仅检测到 0 张时仍输出可预检的空归档，不把清单计作一张卡', async () => {
    const source = library();
    const save = vi.spyOn(files, 'exportFile').mockResolvedValue(true);
    expect((await source.host.runExport()).entryCount).toBe(0);
    expect((await source.host.inspectArchive(save.mock.calls[0][1])).summary.cardCount).toBe(0);
  });

  it.each(['cancel', 'fail'])('第 2 份保存中断（%s）只报告第 1 份，绝不派发第 3 份', async status => {
    const base = await character();
    // 旧记录的不同 ID 归一化后路径相同，分成三个独立文件才能全部保留。
    const source = library(['A/B', 'a-b', 'a b'].map(id => ({ ...base, id })));
    const save = vi.spyOn(files, 'exportFile').mockResolvedValueOnce(true);
    if (status === 'cancel') save.mockResolvedValueOnce(false);
    else save.mockRejectedValueOnce(new Error('private-file-name'));
    await expect(source.host.runExport()).rejects.toThrow(/已确认保存 1\/3 份.*本次备份未完成/);
    expect(save).toHaveBeenCalledTimes(2);
    expect(source.busy).toHaveBeenLastCalledWith(false);
    const first = await source.host.inspectArchive(save.mock.calls[0][1]);
    expect(first.manifest.cards.map(card => card.cardId)).toEqual(['A/B']);
  });

  it('统计阶段可停止；系统保存中途停止只等待当前回执，不再打开下一份', async () => {
    const base = await character();
    const source = library(['A/B', 'a-b'].map(id => ({ ...base, id })), progress => {
      if (progress?.phase === 'planning' && progress.scanned > 0) source.host.cancelBackup();
    });
    const save = vi.spyOn(files, 'exportFile');
    await expect(source.host.runExport()).rejects.toThrow('已停止导出');
    expect(save).not.toHaveBeenCalled();
    const saving = library(Array.from(source.rows.values()));
    save.mockImplementationOnce(async () => {
      saving.host.cancelBackup();
      return true;
    });
    await expect(saving.host.runExport()).rejects.toThrow(/已停止导出.*已确认保存 1\/2 份/);
    expect(save).toHaveBeenCalledOnce();
  });

  it('库内容在两趟之间发生等长变化时不宣告备份成功，分页不前进也不会循环', async () => {
    const card = await character('初始');
    const source = library([card]);
    const save = vi.spyOn(files, 'exportFile').mockResolvedValue(true);
    const list = vi.spyOn(source.repository, 'list');
    list.mockResolvedValueOnce({ items: [card] }).mockResolvedValueOnce({ items: [{ ...card, title: '改变' }] });
    await expect(source.host.runExport()).rejects.toThrow('备份期间卡库内容有变化');
    save.mockClear();
    list.mockResolvedValue({ items: [card], nextCursor: 'loop' });
    await expect(source.host.runExport()).rejects.toThrow('分页异常');
    expect(save).not.toHaveBeenCalled();
  });
});
