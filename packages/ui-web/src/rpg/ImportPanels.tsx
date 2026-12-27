import { Component, Suspense, useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { FolderOpen, Globe, HardDrive } from 'lucide-react';
import { ArenaCharacterDatabaseSelector } from '../arena/ArenaCharacterDatabaseSelector';
import { ArenaRosterImportPanel } from '../arena/ArenaRosterImportPanel';
import { CollapsibleSection } from '../creator/CollapsibleSection';
import { Action, Feedback, muted, sectionTitle } from './bits';
import type { RandomCharacterReader, RpgLibraryProps } from './ports';
import { errorMessage } from './useSession';

const maxJsonSize = 2 * 1024 * 1024;

function parseJson(raw: string): unknown {
  if (raw.length > maxJsonSize) throw new Error('角色卡过大，请改用名字和设定摘录。');
  let data: unknown;
  try { data = JSON.parse(raw); }
  catch { throw new Error('无法解析角色卡，请检查 JSON 格式。'); }
  if (Array.isArray(data)) throw new Error('每次只能导入一张角色卡，请粘贴单个角色的 JSON 对象。');
  return data;
}

export class OptionalSource extends Component<{ label: string; children: ReactNode; onFailure?: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { this.props.onFailure?.(); }
  render() {
    if (this.state.failed) return <Feedback error>{this.props.label}暂时无法加载。仍可从文件或手写资料创建本地模板。</Feedback>;
    return <Suspense fallback={<p className={muted}>正在加载{this.props.label}…</p>}>{this.props.children}</Suspense>;
  }
}

/** Choosing a different source, editing or generating must invalidate any slower file or public read. */
export function useCardRead() {
  const pending = useRef<AbortController | null>(null);
  const [matching, setMatching] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const read = pending;
    return () => read.current?.abort();
  }, []);

  function cancel() {
    pending.current?.abort();
    pending.current = null;
    setMatching(false);
    setError('');
  }

  async function read(kind: 'file' | 'random', reader: RandomCharacterReader, accept: (data: unknown) => void) {
    cancel();
    const controller = new AbortController();
    pending.current = controller;
    setMatching(kind === 'random');
    try {
      const data = await reader(controller.signal);
      if (controller.signal.aborted) return;
      pending.current = null;
      setMatching(false);
      accept(data);
    } catch (cause) {
      if (!controller.signal.aborted) setError(errorMessage(cause, kind === 'file' ? '读取文件失败，请改为粘贴角色卡。' : '随机匹配失败，请重新尝试。'));
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setMatching(false);
      }
    }
  }

  return { cancel, read, error, setError, matching };
}

export function ImportPanels({ Library, busy, onSelectCard, onDirtyChange, incoming }: {
  Library: ComponentType<RpgLibraryProps>;
  busy: boolean;
  onSelectCard: (data: unknown) => void;
  onDirtyChange: (dirty: boolean) => void;
  incoming: ReturnType<typeof useCardRead>;
}) {
  const [libraryFailed, setLibraryFailed] = useState(false);
  const [tab, setTab] = useState<'public' | 'local' | null>(null);

  function openLibrary(next: 'public' | 'local') {
    incoming.cancel();
    setTab(next);
  }

  const modal: RpgLibraryProps['modal'] = {
    isOpen: !!tab && !busy, initialTab: tab ?? 'public', onClose: () => setTab(null),
    selectedType: 'character', allowedTypes: ['character'], allowDeckImport: false,
    selectionMode: 'single', titleOverride: '选择历练角色卡',
    onSelectCard: (_, context) => {
      if (!tab || busy || context.signal?.aborted) return false;
      if (!context.rawSourceData) throw new Error('卡库未能读取角色原文，请重新选择或导入 JSON。');
      onSelectCard(context.rawSourceData);
    },
  };

  return <>
    <OptionalSource label="角色卡库" onFailure={() => setLibraryFailed(true)}>
      <Library modal={modal}>{readRandom =>
        <CollapsibleSection title={sectionTitle(Globe, '在线角色库 / 随机匹配')} keepMounted
          description="可浏览公开卡和自己的私有卡，随机匹配仅从公开库中抽取。">
          <ArenaCharacterDatabaseSelector title={null} className="!mb-0" combatantCount={0}
            onOpenCharacterModal={() => openLibrary('public')} isGenerating={busy}
            isMatching={incoming.matching ? 'character' : null}
            onRandomMatchCharacter={() => void incoming.read('random', readRandom, onSelectCard)} />
        </CollapsibleSection>}
      </Library>
    </OptionalSource>
    <CollapsibleSection title={sectionTitle(FolderOpen, '本地导入（上传 / 粘贴）')} keepMounted
      description="每次导入一张角色卡，JSON 文件最大 2 MiB。">
      <div onInput={incoming.cancel}>
        <ArenaRosterImportPanel disabled={busy} multiple={false} pasteMaxLength={maxJsonSize}
          onDirtyChange={onDirtyChange}
          onUpload={async files => {
            if (!files.length) return;
            const file = files[0];
            await incoming.read('file', async signal => {
              if (files.length !== 1) throw new Error('每次只能导入一张角色卡。');
              if (file.size > maxJsonSize) throw new Error('角色卡超过 2 MiB，请改用名字和设定摘录。');
              const raw = await file.text();
              signal.throwIfAborted();
              return parseJson(raw);
            }, onSelectCard);
          }}
          onPaste={async raw => {
            incoming.cancel();
            // Reject invalid input so ArenaRosterImportPanel keeps the draft for correction.
            onSelectCard(parseJson(raw));
          }}
          onError={cause => incoming.setError(errorMessage(cause, '无法读取该角色卡。'))} />
      </div>
      <Action icon={HardDrive} disabled={busy || libraryFailed} onClick={() => openLibrary('local')}>浏览本机角色库</Action>
    </CollapsibleSection>
    {incoming.error && <Feedback error>{incoming.error}</Feedback>}
  </>;
}
