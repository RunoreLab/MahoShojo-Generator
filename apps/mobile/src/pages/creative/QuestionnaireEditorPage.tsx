import { deriveLocalDataCardIdV1, digestLocalCardPayloadV1 } from '@mahoshojo/local-library/digest';
import { LocalCardRecordV1Schema } from '@mahoshojo/local-library/record';
import type { CardRepository } from '@mahoshojo/local-library/repository';
import { buildSafeFileName } from '@mahoshojo/ui-web/client';
import { LocalQuestionnairePanel, QuestionnaireEditorPageView } from '@mahoshojo/ui-web/questionnaire-editor';
import { cardRepository } from '../../platform/cards';
import { useCreativeGuard, type CreativePageProps } from './ports';

export async function saveQuestionnaire(
  repository: Pick<CardRepository, 'get' | 'putIfAbsent'>,
  data: Record<string, unknown>,
  title: string,
): Promise<'saved' | 'already-present'> {
  if (data.nativeAllowed !== false) throw new Error('自定义问卷不能启用官方原生标记。');
  const contentDigest = await digestLocalCardPayloadV1(data);
  const id = deriveLocalDataCardIdV1(contentDigest);
  const timestamp = new Date().toISOString();
  const record = LocalCardRecordV1Schema.safeParse({
    schemaVersion: 1, storageLocation: 'local', cardType: 'questionnaire', id, contentDigest,
    title: title.trim() || '未命名问卷', data,
    provenance: { kind: 'unsigned', execution: 'edited' },
    createdAt: timestamp, updatedAt: timestamp,
  });
  if (!record.success) throw new Error('问卷无法存入本地卡库，请检查标题长度和内容。');
  if ('written' in await repository.putIfAbsent(record.data)) return 'saved';
  const existing = await repository.get(id);
  if (!existing || existing.cardType !== 'questionnaire' || existing.deletedAt !== undefined) {
    throw new Error('相同内容已被删除或暂时不可用，请先检查本地卡库。');
  }
  return 'already-present';
}

export default function QuestionnaireEditorPage({ download }: CreativePageProps) {
  const guard = useCreativeGuard('问卷编辑或粘贴内容尚未保存，或操作仍在进行。确定离开？');
  return <QuestionnaireEditorPageView libraryLabel="本地问卷库" renderLink={() => null}>
    <LocalQuestionnairePanel {...guard} repository={cardRepository}
      confirmReplace={() => window.confirm('确认放弃当前编辑和粘贴内容，载入新问卷？')}
      saveCard={(data, title) => saveQuestionnaire(cardRepository, data, title)}
      downloadText={(text, name) => download(buildSafeFileName(name.replace(/\.json$/i, ''), 'json', '问卷'), text, 'application/json')} />
  </QuestionnaireEditorPageView>;
}
