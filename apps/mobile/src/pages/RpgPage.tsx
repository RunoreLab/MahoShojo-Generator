import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { Settings } from 'lucide-react';
import { Button } from '@mahoshojo/ui-web/card-library';
import { BaseModal } from '@mahoshojo/ui-web/modal';
import { createRpgProtection, needsRpgGuard, RpgPage as Game } from '@mahoshojo/ui-web/rpg';
import type { RpgProvider, RpgSourcePanelProps } from '@mahoshojo/ui-web/rpg/ports';
import { readProfile } from '../platform/direct';
import { exportFile } from '../platform/files';
import { useLeaveGuard } from '../platform/navigation';
import { createRpgProvider, rpgStorage } from '../platform/rpg';
import { LocalCharacters } from './rpg/LocalCharacters';

type Props = { navigate: (href: string) => void };
const Navigation = createContext<Props['navigate'] | null>(null);

function SourcePanel({ onProvider }: RpgSourcePanelProps) {
  const navigate = useContext(Navigation);
  const [provider, setProvider] = useState<RpgProvider | null>(null);
  useEffect(() => {
    let active = true;
    void readProfile().then(profile => createRpgProvider(profile))
      .catch(() => createRpgProvider(null, '暂时无法读取直连设置，可继续使用本地模板。'))
      .then(value => {
        if (active) {
          setProvider(value);
          onProvider(value);
        }
      });
    return () => {
      active = false;
      onProvider(null);
    };
  }, [onProvider]);

  return <div className="space-y-2">
    <p className="text-sm text-(--app-text-muted) [overflow-wrap:anywhere]">
      {provider ? provider.unavailable ?? provider.label : '正在读取直连设置…'}
    </p>
    <Button type="button" className="min-h-11" onClick={() => navigate?.('/settings')}>
      <Settings aria-hidden size={18} />设置模型连接
    </Button>
  </div>;
}

export default function RpgPage({ navigate }: Props) {
  const protection = useRef(createRpgProtection());
  const exporting = useRef(false);
  const [exportError, setExportError] = useState('');
  useLeaveGuard(() => exporting.current || needsRpgGuard(protection.current),
    '历练有未完成的操作或未保存的资料。离开可能会丢失进度，确定离开？');

  // 共享页同步发起备份，系统文件选择器异步回报结果，取消或失败都要告知用户。
  function download(name: string, text: string) {
    if (exporting.current) return;
    exporting.current = true;
    void exportFile(name, new TextEncoder().encode(text), 'application/json').then(saved => {
      if (!saved) setExportError('已取消导出。请先备份成功，再整理本机存档。');
    }, () => {
      setExportError('未能确认备份是否已保存。请检查文件和设备剩余空间。');
    }).finally(() => { exporting.current = false; });
  }

  return <Navigation.Provider value={navigate}>
    <Game storage={rpgStorage} protection={protection} download={download}
      Library={LocalCharacters} SourcePanel={SourcePanel} />
    <BaseModal isOpen={Boolean(exportError)} title="历练存档备份" maxWidthClassName="max-w-md"
      onClose={() => setExportError('')}>
      <p role="alert">{exportError}</p>
    </BaseModal>
  </Navigation.Provider>;
}
