import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RPG_STORAGE_MAX_BYTES } from '@mahoshojo/contracts/rpg';
import { rpgStorage } from '@/lib/rpg/storage';

const initial = { revision: 0, document: null };
const document = '{"version":1,"heroes":[{"name":"鸢","round":4}]}';

async function corrupt(value: unknown) {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.open('mahoshojo-rpg', 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction('library', 'readwrite');
      tx.onabort = () => reject(tx.error);
      tx.oncomplete = () => resolve();
      const store = tx.objectStore('library');
      if (value === undefined) store.delete('current');
      else store.put(value, 'current');
      db.close();
    };
  });
}

describe('Web 角色历练本机存档', () => {
  beforeEach(() => { vi.stubGlobal('indexedDB', new IDBFactory()); });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('重开连接或重载模块后可读取上一次完整存档', async () => {
    expect(await rpgStorage.read()).toEqual(initial);
    expect(await rpgStorage.write(0, document)).toBe(1);
    vi.resetModules();
    const other = (await import('@/lib/rpg/storage')).rpgStorage;
    expect(await other.read()).toEqual({ revision: 1, document });
    expect(await other.write(1, '{}')).toBe(2);
    expect(await rpgStorage.read()).toEqual({ revision: 2, document: '{}' });
  });

  it('相同版本的多个页面同时写入时，仅一次提交成功', async () => {
    const [a, b] = await Promise.all([rpgStorage.read(), rpgStorage.read()]);
    const writes = await Promise.allSettled([
      rpgStorage.write(a.revision, document), rpgStorage.write(b.revision, '{}'),
    ]);
    expect(writes.filter((w) => w.status === 'fulfilled')).toEqual([{ status: 'fulfilled', value: 1 }]);
    expect(writes.find((w) => w.status === 'rejected')?.reason.message).toMatch(/其他页面/);
    await expect(rpgStorage.write(0, '{}')).rejects.toThrow(/其他页面/);
    expect(await rpgStorage.read()).toEqual({ revision: 1, document: writes[0].status === 'fulfilled' ? document : '{}' });
  });

  it('即使 put 请求成功，事务在提交前回滚也不报告成功', async () => {
    await rpgStorage.write(0, document);
    const put = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(function (this: IDBObjectStore, ...args) {
      const request = put.apply(this, args);
      request.onsuccess = () => this.transaction.abort();
      return request;
    });
    await expect(rpgStorage.write(1, '{}')).rejects.toThrow(/存储权限/);
    expect(await rpgStorage.read()).toEqual({ revision: 1, document });
    expect(await rpgStorage.write(1, '{}')).toBe(2);
  });

  it('存储不可用时明确报错，禁止悄悄创建空存档', async () => {
    vi.stubGlobal('indexedDB', undefined);
    await expect(rpgStorage.read()).rejects.toThrow(/存储权限/);
    await expect(rpgStorage.write(0, document)).rejects.toThrow(/存储权限/);
  });

  it('拒绝错误的格式、版本和 UTF-8 超限的文档', async () => {
    for (const invalid of ['null', '[]', '1', '{', '{"a":1}{}', JSON.stringify({ a: '鸢'.repeat(Math.ceil(RPG_STORAGE_MAX_BYTES / 3)) })]) {
      await expect(rpgStorage.write(0, invalid)).rejects.toThrow(/格式无效/);
    }
    for (const revision of [-1, NaN, 1.5, Number.MAX_SAFE_INTEGER]) {
      await expect(rpgStorage.write(revision, document)).rejects.toThrow(/格式无效/);
    }
    expect(await rpgStorage.read()).toEqual(initial);
  });

  it.each([1, 2])('不覆盖缺少预期对象库或比当前版本更新的数据库 v%d', async (version) => {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('mahoshojo-rpg', version);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => { request.result.close(); resolve(); };
    });
    await expect(rpgStorage.read()).rejects.toThrow(/不兼容/);
    await expect(rpgStorage.write(0, '{}')).rejects.toThrow(/不兼容/);
  });

  it.each([undefined, { version: 2, ...initial }, { version: 1, revision: 1, document: '[]' }])(
    '发现旧库记录缺失或不兼容时阻止覆盖 %#',
    async (bad) => {
      await rpgStorage.write(0, document);
      await corrupt(bad);
      await expect(rpgStorage.read()).rejects.toThrow(/损坏/);
      await expect(rpgStorage.write(0, '{}')).rejects.toThrow(/损坏/);
      await expect(rpgStorage.read()).rejects.toThrow(/损坏/);
    },
  );
});
