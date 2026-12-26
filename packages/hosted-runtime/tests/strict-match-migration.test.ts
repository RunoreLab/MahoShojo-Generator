import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as { DatabaseSync: new (_name: string) => any };
const migration = readFileSync(new URL('../../../drizzle/0023_strict_match_pool.sql', import.meta.url), 'utf8');
const presetSource = readFileSync(new URL('../../../packages/domain/src/presets.ts', import.meta.url), 'utf8');

describe('strict match pool migration', () => {
  it('seeds current presets and qualified public characters and maintains eligibility and ratings', () => {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec(`CREATE TABLE data_cards(id TEXT PRIMARY KEY,user_id INTEGER,type TEXT,is_public INTEGER,review_status TEXT,deleted_at TEXT);
        CREATE TABLE arena_ratings(entity_type TEXT,entity_id TEXT,queue TEXT,rating INTEGER,games INTEGER,PRIMARY KEY(entity_type,entity_id,queue));`);
      db.exec(migration);
      expect(db.prepare("SELECT count(*) n FROM arena_strict_match_pool WHERE entity_type='preset'").get().n).toBe(41);
      const sourceIds = [...presetSource.matchAll(/filename: "([^"]+)"/g)].map(match => match[1]).sort();
      const migrationIds = [...migration.matchAll(/\('preset','([^']+)'/g)].map(match => match[1]).sort();
      expect(migrationIds).toEqual(sourceIds);
      expect(db.prepare("SELECT count(*) n FROM arena_strict_match_pool WHERE random_key<0 OR random_key>4294967295").get().n).toBe(0);
      db.prepare("INSERT INTO data_cards VALUES('c1',1,'character',1,'approved',NULL),('c2',2,'history',1,'approved',NULL),('c3',3,'character',0,'approved',NULL)").run();
      expect(db.prepare("SELECT entity_id,rating,games,bucket FROM arena_strict_match_pool WHERE entity_type='data_card'").all()).toEqual([{entity_id:'c1',rating:1000,games:0,bucket:0}]);
      db.prepare("INSERT INTO arena_ratings VALUES('data_card','c1','strict',1210,12)").run();
      expect(db.prepare("SELECT rating,games,bucket FROM arena_strict_match_pool WHERE entity_id='c1'").get()).toEqual({rating:1210,games:12,bucket:4});
      db.prepare("UPDATE data_cards SET user_id=9 WHERE id='c1'").run();
      expect(db.prepare("SELECT owner_id FROM arena_strict_match_pool WHERE entity_id='c1'").get().owner_id).toBe(9);
      db.prepare("UPDATE data_cards SET is_public=0 WHERE id='c1'").run();
      expect(db.prepare("SELECT count(*) n FROM arena_strict_match_pool WHERE entity_id='c1'").get().n).toBe(0);
      db.prepare("UPDATE data_cards SET is_public=1 WHERE id='c1'").run();
      expect(db.prepare("SELECT rating,games,bucket FROM arena_strict_match_pool WHERE entity_id='c1'").get()).toEqual({rating:1210,games:12,bucket:4});
      db.prepare("DELETE FROM arena_ratings WHERE entity_id='c1' AND queue='strict'").run();
      expect(db.prepare("SELECT rating,games,bucket FROM arena_strict_match_pool WHERE entity_id='c1'").get()).toEqual({rating:1000,games:0,bucket:0});
      db.prepare("UPDATE arena_ratings SET rating=950,games=2 WHERE entity_id='c1' AND queue='strict'").run();
      expect(db.prepare("SELECT rating,games,bucket FROM arena_strict_match_pool WHERE entity_id='c1'").get()).toEqual({rating:1000,games:0,bucket:0});
      expect(db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_strict_match_bucket_random'").get()).toBeTruthy();
      expect(db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_strict_match_rated_rating_random'").get()).toBeTruthy();
    } finally { db.close(); }
  });
});
