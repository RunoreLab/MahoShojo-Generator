'use client';

import { lazy, useEffect, useRef } from 'react';
import { downloadBlob, useUnsavedPageGuard } from '@mahoshojo/ui-web/client';
import { createRpgProtection, isRpgBusy, needsRpgGuard, RpgPage } from '@mahoshojo/ui-web/rpg';
import { rpgStorage } from '@/lib/rpg/storage';

const SourcePanel = lazy(() => import('./RpgSourcePanel').then((m) => ({ default: m.RpgSourcePanel })));
const Library = lazy(() => import('./RpgSourcePanel').then((m) => ({ default: m.RpgLibrary })));

export function WebRpg() {
  const protection = useRef(createRpgProtection());
  const confirmLeave = useUnsavedPageGuard(() => needsRpgGuard(protection.current),
    '仍有未保存的历练资料或进度，确认放弃并离开？', () => !isRpgBusy(protection.current));
  // A same-document Back/Forward navigation can bypass both link clicks and beforeunload.
  // Handle only cancellable traversals without rewriting history or intercepting Next's router.
  useEffect(() => {
    const navigation = (window as Window & { navigation?: EventTarget }).navigation;
    if (!navigation) return;
    function onNavigate(event: Event) {
      const { navigationType, destination } = event as Event & {
        navigationType?: string; destination?: { sameDocument?: boolean; url?: string };
      };
      if (event.defaultPrevented || !event.cancelable || navigationType !== 'traverse'
        || !destination?.sameDocument || !destination.url) return;
      if (new URL(destination.url, location.href).pathname !== location.pathname && !confirmLeave()) {
        event.preventDefault();
      }
    }
    navigation.addEventListener('navigate', onNavigate);
    return () => navigation.removeEventListener('navigate', onNavigate);
  }, [confirmLeave]);
  return <RpgPage storage={rpgStorage} SourcePanel={SourcePanel} Library={Library} protection={protection}
    download={(name, text) => downloadBlob(new Blob([text], { type: 'application/json' }), name)} />;
}
