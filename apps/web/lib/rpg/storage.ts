import {
  RpgStorageDocumentSchema,
  RpgStorageRevisionSchema,
  RpgStorageSnapshotSchema,
} from '@mahoshojo/contracts/rpg';
import type { RpgStorage } from '@mahoshojo/domain/rpg/storage';

const DATABASE = 'mahoshojo-rpg';
const STORE = 'library';
const KEY = 'current';
const incompatible = () => new Error('历练存档损坏或格式不兼容，已停止写入。');
const unavailable = () => new Error('无法访问本机历练存档，请检查浏览器存储权限和剩余空间。');

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DATABASE, 1);
    } catch {
      reject(unavailable());
      return;
    }
    let blocked = false;
    request.onblocked = () => {
      blocked = true;
      reject(new Error('请关闭其他历练页面，再重新打开存档。'));
    };
    request.onerror = () => reject(request.error?.name === 'VersionError' ? incompatible() : unavailable());
    request.onupgradeneeded = () => {
      if (blocked) {
        request.transaction?.abort();
        return;
      }
      request.result.createObjectStore(STORE).add({ version: 1, revision: 0, document: null }, KEY);
    };
    request.onsuccess = () => {
      if (blocked || !request.result.objectStoreNames.contains(STORE)) {
        request.result.close();
        reject(incompatible());
        return;
      }
      resolve(request.result);
    };
  });
}

type Snapshot = Awaited<ReturnType<RpgStorage['read']>>;
type Change = { expectedRevision: number; document: string };

async function transact(change?: Change): Promise<Snapshot> {
  const db = await openDatabase();
  try {
    return await new Promise<Snapshot>((resolve, reject) => {
      let result: Snapshot;
      let failure: Error | undefined;
      // Keep the comparison and replacement in one readwrite transaction across all tabs.
      const tx = change
        ? db.transaction(STORE, 'readwrite', { durability: 'strict' })
        : db.transaction(STORE, 'readonly');
      tx.onabort = () => reject(failure ?? unavailable());
      // Even a successful put may be rolled back by the browser at commit time.
      tx.oncomplete = () => resolve(result);
      const store = tx.objectStore(STORE);
      const request = store.get(KEY);
      request.onsuccess = () => {
        const parsed = RpgStorageSnapshotSchema.safeParse(request.result);
        if (!parsed.success) {
          failure = incompatible();
          tx.abort();
          return;
        }
        const { revision, document } = parsed.data;
        if (!change) {
          result = { revision, document };
          return;
        }
        if (revision !== change.expectedRevision) {
          failure = new Error('历练进度已在其他页面更新，请重新载入存档。');
          tx.abort();
          return;
        }
        result = { revision: revision + 1, document: change.document };
        try {
          store.put({ version: 1, ...result }, KEY);
        } catch {
          tx.abort();
        }
      };
    });
  } finally {
    db.close();
  }
}

export const rpgStorage: RpgStorage = {
  read: () => transact(),
  async write(expectedRevision, document) {
    if (!RpgStorageRevisionSchema.max(Number.MAX_SAFE_INTEGER - 1).safeParse(expectedRevision).success
      || !RpgStorageDocumentSchema.safeParse(document).success) {
      throw new Error('历练存档格式无效或超过 4 MiB，未写入。');
    }
    return (await transact({ expectedRevision, document })).revision;
  },
};
