import { lazy, useMemo, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { createRpgProtection, isRpgBusy, needsRpgGuard, RpgArtProvider, RpgPage } from '@mahoshojo/ui-web/rpg';
import { createDesktopImageHost } from '../platform/local-image-bridge';
import { rpgStorage } from '../features/rpg/storage';
import { downloadTextFile } from '../platform/download-text-file';
import { useLeaveGuard } from './useLeaveGuard';

const SourcePanel = lazy(() => import('../features/rpg/RpgSourcePanel').then((m) => ({ default: m.RpgSourcePanel })));
const Library = lazy(() => import('../features/rpg/RpgSourcePanel').then((m) => ({ default: m.RpgLibrary })));

export function DesktopRpg() {
  // Several visible cards may be reading in parallel, without a save or dialog in progress.
  const imageOperations = useRef(0);
  const images = useMemo(() => createDesktopImageHost(async (command, args) => {
    imageOperations.current++;
    try { return await invoke(command, args); }
    finally { imageOperations.current--; }
  }), []);
  const protection = useRef(createRpgProtection());
  const guard = useLeaveGuard(
    () => imageOperations.current > 0 || needsRpgGuard(protection.current),
    '历练操作尚未完成，请等待读写完成或停止生成后再离开。',
    '窗口关闭保护未能初始化，请重新打开历练页面。',
    () => !imageOperations.current && !isRpgBusy(protection.current) && window.confirm('仍有未保存的历练资料或进度，确认放弃并离开？'),
  );
  return <>
    {guard.message && <p role="alert" className="p-4 text-(--app-accent-strong)">{guard.message}</p>}
    {guard.ready && <RpgArtProvider host={images} protection={protection}>
      <RpgPage storage={rpgStorage} SourcePanel={SourcePanel} Library={Library} protection={protection} download={downloadTextFile} />
    </RpgArtProvider>}
  </>;
}
