import { inferCharacterKind } from '@mahoshojo/domain/data-cards';
import { lockStrictMatch, finishStrictMatch, readActiveStrictMatch, readStrictMatchIdentity } from '../admin/strict-match';
import type { AdminDatabase } from '../admin/database';
import type { NodeDataD1Client } from '../node-runtime/data-ports';
import { digestArenaRatingJson, type ArenaRatingBoundEntity } from './rating-entity-binding';
import { ARENA_PRESET_AUTHORITY } from './generated/arena-preset-authority';
import { projectArenaRatingIdentity } from './rating-identity-projection';

type Reference = Pick<ArenaRatingBoundEntity, 'entityType' | 'entityId'>;
type CardRow = { id: string; user_id: number; data: string; updated_at: string };
type Options = {
  getD1Client?(): NodeDataD1Client | null;
  strictPreset?(_id: string): unknown;
};

function database(options: Options): AdminDatabase {
  const client = options.getD1Client?.();
  // Hono's primary HTTP client supports native statement batching. The narrow
  // read port also permits DR adapters without that capability: fail closed.
  if (!client || !('batch' in client) || typeof client.batch !== 'function') {
    throw new Error('STRICT_MATCH_DATABASE_UNAVAILABLE');
  }
  return client as unknown as AdminDatabase;
}

export function strictGenerationHooks(options: Options) {
  return {
    async readActiveStrictMatch(actorKey: string) {
      if (!/^user:[1-9]\d*$/u.test(actorKey)) throw new Error('STRICT_MATCH_DATABASE_UNAVAILABLE');
      const userId = Number(actorKey.slice(5));
      if (!Number.isSafeInteger(userId)) throw new Error('STRICT_MATCH_DATABASE_UNAVAILABLE');
      return readActiveStrictMatch(database(options), userId);
    },
    async readStrictMatchIdentity(generationId: string) {
      return readStrictMatchIdentity(database(options), generationId);
    },
    async finishStrictMatch(generationId: string, identity: { userId: number; generationRequestId: string; payloadHash: string }) {
      return finishStrictMatch(database(options), generationId, identity);
    },
    async matchStrict({ generationId, generationRequestId, payloadHash, actorKey, payload }: {
      generationId: string; generationRequestId: string; payloadHash: string; actorKey: string; payload: Record<string, unknown>;
    }) {
      const userId = Number(actorKey.slice(5));
      const cardId = (payload.combatants as {sourceDataCardId: string}[])[0]!.sourceDataCardId;
      const db = database(options);
      try {
        const { opponent, flip, ownVersion, opponentVersion } = await lockStrictMatch(db, { generationId, generationRequestId, payloadHash, userId, cardId });
        const own: Reference = { entityType: 'data_card', entityId: cardId };
        const refs = flip ? [opponent, own] : [own, opponent];
        const rows = await db.prepare(`SELECT id,user_id,data,updated_at FROM data_cards
          WHERE id IN (?,?) AND type='character' AND is_public=1 AND review_status='approved' AND deleted_at IS NULL`)
          .bind(cardId, opponent.entityType === 'data_card' ? opponent.entityId : cardId).all<CardRow>();
        if (!rows.success) throw new Error('STRICT_MATCH_DATABASE_UNAVAILABLE');
        const pair = await Promise.all(refs.map(async ref => {
          const isPreset = ref.entityType === 'preset';
          const row = rows.results.find(item => item.id === ref.entityId);
          if (!isPreset && (!row?.updated_at || row.updated_at !== (ref === own ? ownVersion : opponentVersion) || (row.user_id === userId) !== (ref === own))) {
            throw new Error('STRICT_MATCH_CARD_CHANGED');
          }
          const data = isPreset ? options.strictPreset?.(ref.entityId) : JSON.parse(row!.data);
          const projected = projectArenaRatingIdentity(data);
          if (!projected) throw new Error('STRICT_MATCH_CARD_CHANGED');
          const preset = isPreset && ARENA_PRESET_AUTHORITY.find(entry => entry.kind === 'character' && entry.id === ref.entityId);
          if (isPreset && (!preset || preset.ratingIdentityDigest !== await digestArenaRatingJson(projected))) {
            throw new Error('STRICT_MATCH_CARD_CHANGED');
          }
          const kind = inferCharacterKind(projected);
          return {
            entity: { ...ref, contentDigest: preset ? preset.versionToken : await digestArenaRatingJson(data),
              updatedAt: isPreset ? null : row!.updated_at, authorizedUserId: isPreset ? null : userId },
            combatant: { data, type: kind === 'general' ? 'general-character' : kind,
              isPreset, filename: ref.entityId, ...(isPreset ? {} : { sourceDataCardId: ref.entityId }) },
          };
        }));
        payload.combatants = pair.map(item => item.combatant);
        const context = payload.__arenaServerContextV1 as Record<string, unknown>;
        context.ratingEntityBinding = { version: 1, status: 'bound', entities: pair.map(item => item.entity) };
        context.strictRandomMatch = true;
        return null;
      } catch (error) {
        const code = error instanceof Error ? error.message : '';
        const errors: Record<string,string> = {
          STRICT_MATCH_DAILY_LIMIT: '今日严格排位次数已用完',
          STRICT_MATCH_NO_OPPONENT: '暂时没有合适对手，本次未扣次',
          STRICT_MATCH_OWN_CARD_INELIGIBLE: '请使用自己的公开已审核角色卡',
          STRICT_MATCH_CARD_CHANGED: '已锁定的角色发生变化，本局无法继续',
          STRICT_MATCH_ACTIVE: '已有进行中的严格排位，请返回原对局',
          STRICT_MATCH_ALREADY_FINISHED: '该严格排位请求已结束，请重新开始',
          STRICT_MATCH_IDEMPOTENCY_CONFLICT: '该请求标识已用于其他严格排位，请重新开始',
        };
        if (!Object.prototype.hasOwnProperty.call(errors, code)) throw error;
        return Response.json({ code, error: errors[code] }, { status: 409 });
      }
    },
  };
}
