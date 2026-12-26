'use client';

import { lazy, useRef } from 'react';
import { downloadBlob, useUnsavedPageGuard } from '@mahoshojo/ui-web/client';
import { createRpgProtection, isRpgBusy, needsRpgGuard, RpgPage } from '@mahoshojo/ui-web/rpg';
import { rpgStorage } from '@/lib/rpg/storage';

const SourcePanel = lazy(() => import('./RpgSourcePanel').then((m) => ({ default: m.RpgSourcePanel })));

export function WebRpg() {
  const protection = useRef(createRpgProtection());
  useUnsavedPageGuard(() => needsRpgGuard(protection.current),
    '仍有未保存的历练资料或进度，确认放弃并离开？', () => !isRpgBusy(protection.current));
  return <RpgPage storage={rpgStorage} SourcePanel={SourcePanel} protection={protection}
    download={(name, text) => downloadBlob(new Blob([text], { type: 'application/json' }), name)} />;
}
