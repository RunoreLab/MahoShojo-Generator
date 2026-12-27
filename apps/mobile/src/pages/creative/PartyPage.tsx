import { Users } from 'lucide-react';
import { teamMemberName } from '@mahoshojo/domain/team-input';
import { saveImportedUnsignedCharacter } from '@mahoshojo/local-library/imported-unsigned-card';
import { LocalTeamPanel } from '@mahoshojo/ui-web/team';
import { buildSafeFileName } from '@mahoshojo/ui-web/client';
import { CardTextPreview } from './CardTextPreview';
import { cardRepository } from '../../platform/cards';
import { checkExportSize, useCreativeGuard, type CreativePageProps } from './ports';

export default function PartyPage({ download }: CreativePageProps) {
  const guard = useCreativeGuard('队伍编排或粘贴内容尚未保存，或操作仍在进行。确定离开？');
  return <div className="magic-background-white">
    <div className="container"><div className="card">
      <h1 className="title flex items-center justify-center gap-2"><Users aria-hidden />角色组队</h1>
      <p className="subtitle text-center">按队员顺序合并角色设定。可修改每位队员的标识，再保存为一张新的队伍卡。</p>
      <LocalTeamPanel {...guard} repository={cardRepository}
        saveCard={(data, name) => saveImportedUnsignedCharacter(cardRepository, data, name)}
        downloadJson={(data, name) => {
          const text = JSON.stringify(data, null, 2);
          checkExportSize(new TextEncoder().encode(text).length);
          return download(buildSafeFileName(name, 'json', '队伍'), text, 'application/json');
        }}
        renderPreview={({ data }) => <CardTextPreview title={teamMemberName(data)} data={data} />} />
    </div></div>
  </div>;
}
