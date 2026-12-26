import { getStrictRangeCheckResult } from '@mahoshojo/domain/arena-strict-range';
import type { AdminDatabase, AdminPreparedStatement } from './database';

export type StrictMatchEntity = { entityType: 'data_card' | 'preset'; entityId: string };
export type StrictMatchLockInput = { userId: number; generationId: string; generationRequestId: string; payloadHash: string; cardId: string };
export type StrictMatchLock = {
  opponent: StrictMatchEntity;
  flip: boolean;
  ownVersion: string;
  opponentVersion: string | null;
};
type Candidate = StrictMatchEntity & { owner: number | null; rating: number; games: number };
type History = { pair_key: string; created_at: string; status: string };
type LockRow = {
  user_id: number; own_entity_id: string; opponent_type: StrictMatchEntity['entityType'];
  opponent_id: string; flip: number; own_version: string; opponent_version: string | null; status: string;
  generation_request_id: string | null; payload_hash: string | null;
};
const projection = 'entity_type AS entityType,entity_id AS entityId,owner_id AS owner,rating,games';
const HOUR = 3600000;
const key = (x: StrictMatchEntity) => x.entityType + ':' + x.entityId;
const pair = (a: StrictMatchEntity, b: StrictMatchEntity) => [key(a), key(b)].sort().join('|');
const uint = () => crypto.getRandomValues(new Uint32Array(1))[0]!;
const draw = () => uint() / 4294967296;

async function batch(db: AdminDatabase, statements: AdminPreparedStatement[]) {
  const result = await db.batch(statements);
  if (result.length !== statements.length || result.some(row => !row.success)) throw new Error('STRICT_MATCH_DATABASE_UNAVAILABLE');
  return result.map(row => row.results);
}

function dense(db: AdminDatabase) {
  return [16, 6, 10, 6].map((limit, bucket) => {
    const pivot = uint();
    const segment = (op: string) => `SELECT * FROM (SELECT ${projection} FROM arena_strict_match_pool
      WHERE bucket=? AND random_key${op}? ORDER BY random_key LIMIT ?)`;
    return db.prepare(`${segment('>=')} UNION ALL ${segment('<')} LIMIT ?`)
      .bind(bucket, pivot, limit, bucket, pivot, limit, limit);
  });
}

function eligible(own: Candidate, rows: Candidate[], history: History[], day: string, since: string) {
  return rows.flatMap(row => {
    if (row.owner === own.owner || (row.entityType === 'data_card' && getStrictRangeCheckResult(own, row)?.exceededBy)) return [];
    const pairKey = pair(own, row);
    const matches = history.filter(h => h.pair_key === pairKey);
    if (matches.some(h => h.created_at >= since) || matches.filter(h => h.created_at >= day).length >= 2) return [];
    return [{ ...row, diff: Math.abs(row.rating - own.rating), recent: matches.length > 0, pairKey }];
  });
}

export function chooseStrictOpponent(rows: ReturnType<typeof eligible>, rng = draw) {
  if (!rows.length) throw new Error('STRICT_MATCH_NO_OPPONENT');
  const zero = rows.filter(r => !r.games && r.diff <= 50);
  const played = rows.filter(r => r.games > 0);
  let group = zero.length && (!played.length || rng() < 0.4) ? zero : played.length ? played : rows;
  const nearest = (list: typeof group) => Math.min(...list.map(r => r.diff));
  const fresh = group.filter(r => !r.recent);
  if (nearest(fresh) <= nearest(group) + 200) group = fresh;
  group.sort((a, b) => a.diff - b.diff);
  // Retain ties and all near neighbours. Never pad a nonempty 400-point pool with distant cards.
  const edge = Math.max(group[0]!.diff, Math.min(400, Math.max(50, group[5]?.diff ?? 400)));
  const pool = group.filter(r => r.diff <= edge);
  const weights = pool.map(r => 1 / (1 + (r.diff / 100) ** 2));
  let ticket = rng() * weights.reduce((a,b) => a+b, 0);
  return pool.find((_, i) => (ticket -= weights[i]!) < 0) ?? pool[pool.length - 1]!;
}

function lockOf(row: LockRow, input: StrictMatchLockInput): StrictMatchLock {
  if (row.user_id !== input.userId || row.own_entity_id !== input.cardId) throw new Error('STRICT_MATCH_IDEMPOTENCY_CONFLICT');
  if (row.status !== 'locked') throw new Error('STRICT_MATCH_ALREADY_FINISHED');
  if (row.generation_request_id !== input.generationRequestId || row.payload_hash !== input.payloadHash) {
    throw new Error('STRICT_MATCH_IDEMPOTENCY_CONFLICT');
  }
  return { opponent: { entityType: row.opponent_type, entityId: row.opponent_id },
    flip: row.flip === 1, ownVersion: row.own_version, opponentVersion: row.opponent_version };
}

const historySql = `SELECT pair_key,created_at,status FROM arena_strict_matches WHERE user_id=? AND created_at>=?
 UNION ALL SELECT e.pair_key,e.created_at,'finished' FROM arena_rating_events e
 WHERE e.user_id=? AND e.queue='strict' AND e.status='applied' AND e.created_at>=?
 AND NOT EXISTS (SELECT 1 FROM arena_strict_matches m WHERE m.generation_id=e.generation_id)`;
export async function countStrictMatchUsage(db: AdminDatabase, userId: number, since: string) {
  const row = await db.prepare(`SELECT COUNT(*) AS n FROM (${historySql})`)
    .bind(userId, since, userId, since).first<{ n: number }>();
  if (!row) throw new Error('STRICT_MATCH_DATABASE_UNAVAILABLE');
  return row.n;
}

const readLock = 'SELECT user_id,own_entity_id,opponent_type,opponent_id,flip,own_version,opponent_version,status,generation_request_id,payload_hash FROM arena_strict_matches WHERE generation_id=?';
export async function readStrictMatchIdentity(db: AdminDatabase, generationId: string) {
  const result = await db.prepare(`SELECT generation_id AS generationId,user_id AS userId,
    generation_request_id AS generationRequestId,payload_hash AS payloadHash,status
    FROM arena_strict_matches WHERE generation_id=?`).bind(generationId)
    .all<{ generationId: string; userId: number; generationRequestId: string | null; payloadHash: string | null; status: 'locked' | 'finished' }>();
  if (!result.success) throw new Error('STRICT_MATCH_DATABASE_UNAVAILABLE');
  return result.results[0] ?? null;
}
export async function readActiveStrictMatch(db: AdminDatabase, userId: number): Promise<string | null> {
  const result = await db.prepare("SELECT generation_id FROM arena_strict_matches WHERE user_id=? AND status='locked' ORDER BY created_at LIMIT 1")
    .bind(userId).all<{ generation_id: string }>();
  if (!result.success) throw new Error('STRICT_MATCH_DATABASE_UNAVAILABLE');
  return result.results[0]?.generation_id ?? null;
}

export async function lockStrictMatch(db: AdminDatabase, input: StrictMatchLockInput): Promise<StrictMatchLock> {
  const { userId, generationId, cardId } = input;
  const now = Date.now();
  const iso = (hours: number) => new Date(now - hours * HOUR).toISOString();
  const day = iso(0).slice(0,10) + 'T00:00:00.000Z';
  const args = [userId, iso(24), userId, iso(24)];
  const prior = db.prepare(readLock).bind(generationId);
  const [saved, mine, recent, active] = await batch(db, [
    prior, db.prepare(`SELECT ${projection} FROM arena_strict_match_pool WHERE entity_type='data_card' AND entity_id=? AND owner_id=?`).bind(cardId,userId),
    db.prepare(historySql).bind(...args),
    db.prepare("SELECT generation_id FROM arena_strict_matches WHERE user_id=? AND status='locked' LIMIT 1").bind(userId),
  ]);
  if (saved?.[0]) {
    lockOf(saved[0] as LockRow, input);
    // A new Redis reservation cannot prove that an older producer with this
    // identity is gone. Replays subscribe to the existing reservation instead.
    throw new Error('STRICT_MATCH_ACTIVE');
  }
  const own = mine?.[0] as Candidate | undefined;
  if (!own) throw new Error('STRICT_MATCH_OWN_CARD_INELIGIBLE');
  const history = recent as History[];
  if (history.filter(h => h.created_at >= day).length >= 20) throw new Error('STRICT_MATCH_DAILY_LIMIT');
  if (active?.length) throw new Error('STRICT_MATCH_ACTIVE');
  const sparse = own.rating >= 1125;
  const sampled = await batch(db, [
    db.prepare(`SELECT ${projection} FROM arena_strict_match_pool WHERE bucket=4 AND rating>=? ORDER BY rating,random_key LIMIT 24`).bind(own.rating),
    db.prepare(`SELECT ${projection} FROM arena_strict_match_pool WHERE bucket=4 AND rating<? ORDER BY rating DESC,random_key DESC LIMIT 24`).bind(own.rating),
    ...(sparse ? [] : dense(db)),
  ]);
  const valid = eligible(own, sampled.flat() as Candidate[], history, day, iso(6));
  if (sparse && valid.length < 6) valid.push(...eligible(own, (await batch(db, dense(db))).flat() as Candidate[], history, day, iso(6)));
  const opp = chooseStrictOpponent(valid);
  // Compare the entire bounded history in the same statement as the insert.
  // It is append-only in this window, so a concurrent lock invalidates the draw.
  const insert = db.prepare(`INSERT OR IGNORE INTO arena_strict_matches
    (generation_id,user_id,own_entity_id,opponent_type,opponent_id,own_rating,opponent_rating,flip,status,created_at,pair_key,own_version,opponent_version,generation_request_id,payload_hash)
    SELECT ?,?,a.id,p.entity_type,p.entity_id,s.rating,p.rating,?,'locked',strftime('%Y-%m-%dT%H:%M:%fZ','now'),?,a.updated_at,b.updated_at,?,?
    FROM data_cards a JOIN arena_strict_match_pool s ON s.entity_type='data_card' AND s.entity_id=a.id
    JOIN arena_strict_match_pool p ON p.entity_type=? AND p.entity_id=?
    LEFT JOIN data_cards b ON p.entity_type='data_card' AND b.id=p.entity_id
    WHERE a.id=? AND a.user_id=? AND a.type='character' AND a.is_public=1 AND a.review_status='approved' AND a.deleted_at IS NULL
    AND s.rating=? AND s.games=? AND p.rating=? AND p.games=?
    AND (p.entity_type='preset' OR (b.type='character' AND b.is_public=1 AND b.review_status='approved' AND b.deleted_at IS NULL AND b.user_id<>a.user_id))
    AND strftime('%Y-%m-%d','now')=?
    AND NOT EXISTS (SELECT 1 FROM battle_report_generations WHERE id=?)
    AND NOT EXISTS (SELECT 1 FROM arena_strict_matches WHERE user_id=? AND status='locked')
    AND (SELECT COUNT(*) FROM (${historySql}))=?`)
    .bind(generationId,userId,uint() & 1,opp.pairKey,input.generationRequestId,input.payloadHash,opp.entityType,opp.entityId,cardId,userId,
      own.rating,own.games,opp.rating,opp.games,day.slice(0,10),generationId,userId,...args,history.length);
  const [, locked] = await batch(db,[insert,prior]);
  if (!locked?.[0]) throw new Error('STRICT_MATCH_LOCK_CONFLICT');
  return lockOf(locked[0] as LockRow, input);
}

export async function finishStrictMatch(db: AdminDatabase, generationId: string, identity: { userId: number; generationRequestId: string; payloadHash: string }) {
  const now = new Date().toISOString();
  const [, matched] = await batch(db, [
    db.prepare("UPDATE arena_strict_matches SET status='finished',finished_at=? WHERE generation_id=? AND user_id=? AND generation_request_id=? AND payload_hash=? AND status='locked'")
      .bind(now,generationId,identity.userId,identity.generationRequestId,identity.payloadHash),
    db.prepare("SELECT generation_id FROM arena_strict_matches WHERE generation_id=? AND user_id=? AND generation_request_id=? AND payload_hash=? AND status='finished'")
      .bind(generationId,identity.userId,identity.generationRequestId,identity.payloadHash),
    db.prepare("DELETE FROM arena_strict_matches WHERE generation_id IN (SELECT generation_id FROM arena_strict_matches WHERE status='finished' AND created_at<? ORDER BY created_at LIMIT 4)")
      .bind(new Date(Date.now()-720*HOUR).toISOString()),
  ]);
  return Boolean(matched?.length);
}

export async function verifyStrictMatch(db: AdminDatabase, userId: number, generationId: string, entities: readonly StrictMatchEntity[]) {
  const row = await db.prepare(readLock).bind(generationId).first<LockRow>();
  if (!row || row.user_id !== userId || entities.length !== 2) return false;
  return key(entities[row.flip]!) === 'data_card:' + row.own_entity_id
    && key(entities[1-row.flip]!) === row.opponent_type + ':' + row.opponent_id;
}
