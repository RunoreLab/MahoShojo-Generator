import { useEffect, useRef, useState } from 'react';
import type { LocalCardRecordV1 } from '@mahoshojo/local-library/record';
import { Button } from '@mahoshojo/ui-web/card-library';
import { BaseModal } from '@mahoshojo/ui-web/modal';
import type { RpgLibraryProps } from '@mahoshojo/ui-web/rpg/ports';
import { cardRepository } from '../../platform/cards';

type Summary = Pick<LocalCardRecordV1, 'title' | 'id' | 'contentDigest' | 'updatedAt'>;
type Modal = RpgLibraryProps['modal'];
const pageSize = 30;

// 单卡可达 1 MiB。只留标题与版本，避免搜索时常驻整个卡库的正文和签名。
export async function readCharacterIndex(signal: AbortSignal): Promise<Summary[]> {
  const rows = new Map<string, Summary>();
  let cursor: string | undefined;
  do {
    signal.throwIfAborted();
    const page = await cardRepository.list({ cardTypes: ['character'], limit: pageSize, cursor });
    signal.throwIfAborted();
    for (const { title, id, contentDigest, updatedAt } of page.items) {
      rows.set(id, { title, id, contentDigest, updatedAt });
    }
    cursor = page.nextCursor;
  } while (cursor);
  return [...rows.values()];
}

export async function selectCharacter(row: Summary, modal: Modal, signal: AbortSignal) {
  signal.throwIfAborted();
  const record = await cardRepository.get(row.id);
  signal.throwIfAborted();
  if (!record || record.deletedAt || record.cardType !== 'character' ||
      record.contentDigest !== row.contentDigest || record.updatedAt !== row.updatedAt ||
      !record.data || typeof record.data !== 'object' || Array.isArray(record.data) || !modal.onSelectCard) {
    throw new Error('角色卡已变更或无法读取。');
  }
  const accepted = await modal.onSelectCard(record.data, {
    selectionId: 'local:' + record.id,
    storageLocation: 'local',
    rawSourceData: record.data,
    signal,
  });
  if (accepted !== false && !signal.aborted) modal.onClose();
}

function CharacterPicker({ modal }: { modal: Modal }) {
  const [rows, setRows] = useState<Summary[] | null>(null);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(pageSize);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const selection = pending;
    void readCharacterIndex(controller.signal).then(setRows, () => {
      if (!controller.signal.aborted) setError('无法打开角色库，请关闭后重试，也可导入角色 JSON。');
    });
    return () => {
      controller.abort();
      selection.current?.abort();
    };
  }, []);

  async function choose(row: Summary) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setError('');
    setBusy(true);
    try {
      await selectCharacter(row, modal, controller.signal);
    } catch {
      if (!controller.signal.aborted) setError('这张角色卡已变更或无法提取资料，请重新打开角色库或选择其他卡。');
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const needle = query.trim().toLowerCase();
  const matches = rows?.filter(row => row.title.toLowerCase().includes(needle));
  return <BaseModal isOpen title={modal.titleOverride} maxWidthClassName="max-w-lg"
    description="从本机角色卡提取资料，可在下一步修改。原卡保持不变。"
    onClose={() => { pending.current?.abort(); modal.onClose(); }}>
    <div className="space-y-3">
      <input type="search" aria-label="搜索本机角色卡" placeholder="搜索角色卡标题" value={query}
        className="min-h-11 w-full rounded-lg border border-(--app-input-border) bg-(--app-surface) px-3"
        onChange={event => { setQuery(event.target.value); setLimit(pageSize); }} />
      {error && <p role="alert" className="text-sm text-(--app-accent-strong)">{error}</p>}
      {!rows && !error && <p role="status">正在读取本机角色卡…</p>}
      {matches && !matches.length && <p role="status" className="text-sm text-(--app-text-muted)">
        {rows?.length ? '没有符合条件的角色卡。' : '本机暂无角色卡。可以返回导入 JSON，或手写角色资料。'}
      </p>}
      {matches && <ul className="space-y-2">{matches.slice(0, limit).map(row => <li key={row.id}>
        <Button type="button" className="min-h-12 w-full flex-wrap justify-between gap-x-3 text-left"
          disabled={busy} onClick={() => void choose(row)}>
          <span className="min-w-0 [overflow-wrap:anywhere]">{row.title}</span>
          <span className="text-xs text-(--app-text-muted)">{new Date(row.updatedAt).toLocaleString()}</span>
        </Button>
      </li>)}</ul>}
      {matches && matches.length > limit && <Button type="button" className="min-h-11 w-full" disabled={busy}
        onClick={() => setLimit(limit + pageSize)}>显示更多 · 还剩 {matches.length - limit} 张</Button>}
    </div>
  </BaseModal>;
}

// children 是在线角色库与公开随机匹配入口。Android 本地模式只挂载共享页的本机选择器。
export function LocalCharacters({ modal }: RpgLibraryProps) {
  return modal.isOpen ? <CharacterPicker modal={modal} /> : null;
}
