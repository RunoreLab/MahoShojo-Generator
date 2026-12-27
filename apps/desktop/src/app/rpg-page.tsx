import { lazy, useRef } from 'react';
import { createRpgProtection, isRpgBusy, needsRpgGuard, RpgPage } from '@mahoshojo/ui-web/rpg';
import { rpgStorage } from '../features/rpg/storage';
import { downloadTextFile } from '../platform/download-text-file';
import { useLeaveGuard } from './useLeaveGuard';

const SourcePanel = lazy(() => import('../features/rpg/RpgSourcePanel').then((m) => ({ default: m.RpgSourcePanel })));
const Library = lazy(() => import('../features/rpg/RpgSourcePanel').then((m) => ({ default: m.RpgLibrary })));

export function DesktopRpg() {
  const protection = useRef(createRpgProtection());
  const guard = useLeaveGuard(
    () => needsRpgGuard(protection.current),
    '历练操作尚未完成，请等待保存或停止生成后再离开。',
    '窗口关闭保护未能初始化，请重新打开历练页面。',
    () => !isRpgBusy(protection.current) && window.confirm('仍有未保存的历练资料或进度，确认放弃并离开？'),
  );
  return <>
    {guard.message && <p role="alert" className="p-4 text-(--app-accent-strong)">{guard.message}</p>}
    {guard.ready && <RpgPage storage={rpgStorage} SourcePanel={SourcePanel} Library={Library} protection={protection} download={downloadTextFile} />}
  </>;
}
