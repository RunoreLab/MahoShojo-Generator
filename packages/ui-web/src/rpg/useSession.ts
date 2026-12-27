import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { emptyWorld, parseWorld, readWorldDocument, type World } from '@mahoshojo/domain/rpg';
import type { RpgStorage } from '@mahoshojo/domain/rpg/storage';

/** Read synchronously by the host's existing beforeunload and route guards. */
export interface RpgProtection {
  writing: boolean; generating: boolean; unsaved: boolean; editing: boolean;
}
export const createRpgProtection = (): RpgProtection => ({
  writing: false, generating: false, unsaved: false, editing: false,
});
export const isRpgBusy = (p: RpgProtection) => p.writing || p.generating;
export const needsRpgGuard = (p: RpgProtection) => isRpgBusy(p) || p.unsaved || p.editing;
export type Protection = RefObject<RpgProtection>;
export type Apply = (change: (world: World) => World, after?: () => void) => void;

type Snapshot = { data: World; revision: number };
type Pending = { data: World; revision: number; after?: () => void };
export const errorMessage = (e: unknown, fallback: string) => e instanceof Error && e.message ? e.message : fallback;

export function useSession(storage: RpgStorage, protection: Protection) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<Pending | null>(null);
  const [error, setError] = useState('');
  const [raw, setRaw] = useState<string | null>(null);
  const epoch = useRef(0);
  const current = useRef<Snapshot | null>(null);
  const reload = useCallback(async () => {
    if (protection.current.writing) return;
    const token = ++epoch.current;
    setError('');
    setRaw(null);
    setFailed(null);
    setSnapshot(null);
    current.current = null;
    protection.current.unsaved = false;
    try {
      const { document, revision } = await storage.read();
      if (token !== epoch.current) return;
      if (document !== null) setRaw(document);
      const { data, upgraded } = document === null ? { data: emptyWorld(), upgraded: false } : readWorldDocument(document);
      const value = { data, revision };
      current.current = value;
      setSnapshot(value);
      // Keep the exact original available until the first successful v2 write.
      if (!upgraded) setRaw(null);
    } catch (e) {
      if (token === epoch.current) setError(errorMessage(e, '无法载入本机进度。'));
    }
  }, [storage, protection]);

  useEffect(() => {
    const loadCounter = epoch;
    void reload();
    return () => { loadCounter.current++; };
  }, [reload]);

  async function write(operation: Pending) {
    if (protection.current.writing || !current.current) return;
    const token = epoch.current;
    protection.current.writing = true;
    setSaving(true);
    setError('');
    try {
      const document = JSON.stringify(operation.data);
      // Never replace a readable save with a document the next launch would reject.
      const data = parseWorld(document);
      const revision = await storage.write(operation.revision, document);
      if (token !== epoch.current) return;
      protection.current.unsaved = false;
      setFailed(null);
      const value = { data, revision };
      current.current = value;
      setSnapshot(value);
      setRaw(null);
    } catch (e) {
      if (token === epoch.current) {
        protection.current.unsaved = true;
        setFailed(operation);
        setError(errorMessage(e, '保存失败，尚未确认本机进度。'));
      }
      return;
    } finally {
      if (token === epoch.current) {
        protection.current.writing = false;
        setSaving(false);
      }
    }
    operation.after?.();
  }

  const apply: Apply = (change, after) => {
    // A rapid second click from a stale render may not enqueue a second purchase or reward.
    if (!snapshot || current.current !== snapshot || protection.current.writing || failed) return;
    try {
      const data = change(snapshot.data);
      if (data === snapshot.data) { after?.(); return; }
      void write({ data, revision: snapshot.revision, after });
    } catch (e) {
      setError(errorMessage(e, '操作未完成。'));
    }
  };

  return {
    data: snapshot?.data, apply, saving, failed, error, raw, reload, setError,
    retry: () => { if (failed) void write(failed); },
  };
}
