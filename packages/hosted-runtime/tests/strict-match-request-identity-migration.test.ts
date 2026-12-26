import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test } from 'vitest';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as { DatabaseSync: new (_name: string) => any };
const poolMigration = readFileSync(new URL('../../../drizzle/0023_strict_match_pool.sql', import.meta.url), 'utf8');
const identityMigration = readFileSync(new URL('../../../drizzle/0024_strict_match_request_identity.sql', import.meta.url), 'utf8');

test('request identity migration preserves historical locks and stores new identities', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`CREATE TABLE data_cards(id TEXT PRIMARY KEY,user_id INTEGER,type TEXT,is_public INTEGER,review_status TEXT,deleted_at TEXT);
      CREATE TABLE arena_ratings(entity_type TEXT,entity_id TEXT,queue TEXT,rating INTEGER,games INTEGER,PRIMARY KEY(entity_type,entity_id,queue));`);
    db.exec(poolMigration);
    db.exec(`INSERT INTO arena_strict_matches
      (generation_id,user_id,own_entity_id,opponent_type,opponent_id,own_rating,opponent_rating,flip,status,created_at,finished_at,pair_key,own_version,opponent_version)
      VALUES ('old-locked',1,'card-a','preset','M01_centaurea.json',1000,1020,0,'locked','2026-12-14T00:00:00.000Z',NULL,'pair-a','v1',NULL),
             ('old-finished',2,'card-b','data_card','card-c',1010,990,1,'finished','2026-12-14T00:00:01.000Z','2026-12-14T00:05:00.000Z','pair-b','v2','v3');`);
    const before = db.prepare('SELECT * FROM arena_strict_matches ORDER BY generation_id').all();

    db.exec(identityMigration);

    const columns = db.prepare("SELECT name,type,\"notnull\" AS is_required FROM pragma_table_info('arena_strict_matches') WHERE name IN ('generation_request_id','payload_hash') ORDER BY name").all();
    expect(columns).toEqual([
      { name: 'generation_request_id', type: 'TEXT', is_required: 0 },
      { name: 'payload_hash', type: 'TEXT', is_required: 0 },
    ]);
    expect(db.prepare('SELECT * FROM arena_strict_matches ORDER BY generation_id').all()).toEqual(
      before.map((row: Record<string, unknown>) => ({ ...row, generation_request_id: null, payload_hash: null })),
    );

    db.prepare(`INSERT INTO arena_strict_matches
      (generation_id,user_id,own_entity_id,opponent_type,opponent_id,own_rating,opponent_rating,flip,status,created_at,pair_key,generation_request_id,payload_hash)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      'new-locked', 3, 'card-d', 'preset', 'M02_white_rose.json', 1000, 1000, 0, 'locked',
      '2026-12-15T00:00:00.000Z', 'pair-c', 'request-3', '0123456789abcdef',
    );
    expect(db.prepare('SELECT generation_request_id,payload_hash,status FROM arena_strict_matches WHERE generation_id=?').get('new-locked'))
      .toEqual({ generation_request_id: 'request-3', payload_hash: '0123456789abcdef', status: 'locked' });
  } finally {
    db.close();
  }
});
