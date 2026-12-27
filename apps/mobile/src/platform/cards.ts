import {
  LocalCardIdSchema, LocalCardRecordV1Schema, type LocalCardRecordV1,
} from '@mahoshojo/local-library/record';
import { digestLocalCardPayloadV1 } from '@mahoshojo/local-library/digest';
import { LocalCardPageSchema, LocalCardQuerySchema, type CardRepository } from '@mahoshojo/local-library/repository';
import { mobile, MobileError } from './bridge';

export async function checkedCard(value: unknown) {
  const card = LocalCardRecordV1Schema.parse(value);
  if (card.contentDigest !== await digestLocalCardPayloadV1(card.data)) {
    throw new MobileError('卡片摘要与内容不一致，请检查原件。');
  }
  // 本地导入无法证明在线签名的新鲜性。
  if (card.provenance.kind === 'official-signed') {
    card.provenance = { ...card.provenance, kind: 'signature-unverified' };
  }
  return card;
}

async function decode(record: unknown) {
  if (typeof record !== 'string') throw new MobileError('本机卡片记录格式异常。');
  return checkedCard(JSON.parse(record));
}

async function save(op: 'cardPut' | 'cardInsert', value: LocalCardRecordV1) {
  const record = JSON.stringify(await checkedCard(value));
  if (new TextEncoder().encode(record).length > 1024 * 1024) throw new MobileError('单卡超过 1 MiB。');
  const { written } = await mobile(op, { record });
  if (typeof written !== 'boolean') throw new MobileError('保存结果未知，请检查本地库。');
  return written;
}

export const cardRepository: CardRepository & { purge(id: string): Promise<void> } = {
  async get(id) {
    const key = LocalCardIdSchema.parse(id);
    const { record } = await mobile('cardGet', { id: key });
    if (record === null) return null;
    const value = await decode(record);
    if (value.id !== key) throw new MobileError('读取的卡片与所选卡片不符。');
    return value;
  },
  async list(input) {
    const query = LocalCardQuerySchema.parse(input);
    const { items, nextCursor } = await mobile('cardList', query);
    if (!Array.isArray(items) || items.length > query.limit || (nextCursor !== undefined && nextCursor === query.cursor)) {
      throw new MobileError('本机卡片列表无效。');
    }
    const page = LocalCardPageSchema.parse({ items: await Promise.all(items.map(decode)), nextCursor });
    if (page.items.some(card => (!query.includeDeleted && card.deletedAt) ||
      (query.cardTypes?.length && !query.cardTypes.includes(card.cardType)))) {
      throw new MobileError('卡片筛选结果无效。');
    }
    return page;
  },
  async put(record) {
    if (!await save('cardPut', record)) throw new MobileError('卡片未保存。');
  },
  async putIfAbsent(record) {
    return await save('cardInsert', record) ? { written: true } : { alreadyPresent: true };
  },
  async delete(id) { await mobile('cardDelete', { id: LocalCardIdSchema.parse(id) }); },
  async restore(id) { await mobile('cardRestore', { id: LocalCardIdSchema.parse(id) }); },
  async purge(id) { await mobile('cardPurge', { id: LocalCardIdSchema.parse(id) }); },
};
