-- Narrow candidate metadata only. No card bodies are duplicated here.
CREATE TABLE IF NOT EXISTS arena_strict_match_pool (
  entity_type TEXT NOT NULL CHECK(entity_type IN ('data_card','preset')),
  entity_id TEXT NOT NULL,
  owner_id INTEGER,
  rating INTEGER NOT NULL DEFAULT 1000,
  games INTEGER NOT NULL DEFAULT 0,
  random_key INTEGER NOT NULL CHECK(random_key BETWEEN 0 AND 4294967295),
  bucket INTEGER GENERATED ALWAYS AS (CASE WHEN games=0 THEN 0 WHEN rating<975 THEN 1 WHEN rating<1025 THEN 2 WHEN rating<1075 THEN 3 ELSE 4 END) STORED,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(entity_type,entity_id)
);
CREATE INDEX IF NOT EXISTS idx_strict_match_bucket_random ON arena_strict_match_pool(bucket,random_key);
CREATE INDEX IF NOT EXISTS idx_strict_match_rated_rating_random ON arena_strict_match_pool(bucket,rating,random_key) WHERE bucket=4;

CREATE TABLE IF NOT EXISTS arena_strict_matches (
  generation_id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  own_entity_id TEXT NOT NULL,
  opponent_type TEXT NOT NULL CHECK(opponent_type IN ('data_card','preset')),
  opponent_id TEXT NOT NULL,
  own_rating INTEGER NOT NULL,
  opponent_rating INTEGER NOT NULL,
  flip INTEGER NOT NULL CHECK(flip IN (0,1)),
  status TEXT NOT NULL CHECK(status IN ('locked','finished')),
  created_at TEXT NOT NULL,
  finished_at TEXT,
  pair_key TEXT NOT NULL,
  own_version TEXT,
  opponent_version TEXT
);
CREATE INDEX IF NOT EXISTS idx_strict_matches_user_created ON arena_strict_matches(user_id,created_at);
CREATE INDEX IF NOT EXISTS idx_strict_matches_created ON arena_strict_matches(created_at);

-- Current authoritative preset directory. Unlisted historical rating rows are deliberately omitted.
INSERT OR IGNORE INTO arena_strict_match_pool(entity_type,entity_id,owner_id,rating,games,random_key) VALUES
('preset','M01_centaurea.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','M02_white_rose.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','M03_little_brocade.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','M04_boxue.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','M05_kite.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','M06_sparrow.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','M07_margaret.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','M08_asagao.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','M09_pine_flower.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','M10_mugwort.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','M11_sunflower.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','M12_greatness_in_simplicity.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','M16_xuemo.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','M13_greatness_in_complexity.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','M14_centaurea_claw_marks.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','M15_centaurea_in_heart.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','M90_goose.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','U_MG_solo.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','U_MG_solo_weak.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','U_MG_solo_strong.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','U_MG_solo_top.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','U_MG_team.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','U_MG_team_weak.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','U_MG_team_strong.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','U_MG_team_top.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','C01_egg.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','C02_pupa.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','C03_choir_and_dancer.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','C04_flesh_spider_web.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','C05_cinder_guard_spider.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','C06_moth.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','C07_returning_to_simplicity.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','C08_silent_worm.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','U_CS_solo.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','U_CS_solo_weak.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','U_CS_solo_strong.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','U_CS_solo_boss.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','U_CS_horde.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','U_CS_horde_weak.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','U_CS_horde_strong.json',NULL,1000,0,(abs(random()) % 4294967296)),
('preset','U_CS_horde_tide.json',NULL,1000,0,(abs(random()) % 4294967296));

UPDATE arena_strict_match_pool SET
 rating=COALESCE((SELECT rating FROM arena_ratings WHERE entity_type='preset' AND entity_id=arena_strict_match_pool.entity_id AND queue='strict'),1000),
 games=COALESCE((SELECT games FROM arena_ratings WHERE entity_type='preset' AND entity_id=arena_strict_match_pool.entity_id AND queue='strict'),0)
WHERE entity_type='preset';

INSERT OR IGNORE INTO arena_strict_match_pool(entity_type,entity_id,owner_id,rating,games,random_key)
SELECT 'data_card',d.id,d.user_id,COALESCE(r.rating,1000),COALESCE(r.games,0),(abs(random()) % 4294967296)
FROM data_cards d LEFT JOIN arena_ratings r ON r.entity_type='data_card' AND r.entity_id=d.id AND r.queue='strict'
WHERE d.type='character' AND d.is_public=1 AND d.review_status='approved' AND d.deleted_at IS NULL;

CREATE TRIGGER IF NOT EXISTS trg_strict_pool_card_insert AFTER INSERT ON data_cards
WHEN NEW.type='character' AND NEW.is_public=1 AND NEW.review_status='approved' AND NEW.deleted_at IS NULL BEGIN
 INSERT OR IGNORE INTO arena_strict_match_pool(entity_type,entity_id,owner_id,rating,games,random_key)
 SELECT 'data_card',NEW.id,NEW.user_id,COALESCE(r.rating,1000),COALESCE(r.games,0),(abs(random()) % 4294967296) FROM arena_ratings r WHERE r.entity_type='data_card' AND r.entity_id=NEW.id AND r.queue='strict';
 INSERT OR IGNORE INTO arena_strict_match_pool(entity_type,entity_id,owner_id,rating,games,random_key)
 SELECT 'data_card',NEW.id,NEW.user_id,1000,0,(abs(random()) % 4294967296) WHERE NEW.type='character' AND NEW.is_public=1 AND NEW.review_status='approved' AND NEW.deleted_at IS NULL;
END;
CREATE TRIGGER IF NOT EXISTS trg_strict_pool_card_update AFTER UPDATE OF type,is_public,review_status,deleted_at,user_id ON data_cards BEGIN
 DELETE FROM arena_strict_match_pool WHERE entity_type='data_card' AND entity_id=NEW.id AND (NEW.type IS NOT 'character' OR NEW.is_public IS NOT 1 OR NEW.review_status IS NOT 'approved' OR NEW.deleted_at IS NOT NULL);
 UPDATE arena_strict_match_pool SET owner_id=NEW.user_id WHERE owner_id IS NOT NEW.user_id AND entity_type='data_card' AND entity_id=NEW.id AND NEW.type='character' AND NEW.is_public=1 AND NEW.review_status='approved' AND NEW.deleted_at IS NULL;
 INSERT OR IGNORE INTO arena_strict_match_pool(entity_type,entity_id,owner_id,rating,games,random_key)
 SELECT 'data_card',NEW.id,NEW.user_id,COALESCE(r.rating,1000),COALESCE(r.games,0),(abs(random()) % 4294967296) FROM arena_ratings r WHERE r.entity_type='data_card' AND r.entity_id=NEW.id AND r.queue='strict' AND NEW.type='character' AND NEW.is_public=1 AND NEW.review_status='approved' AND NEW.deleted_at IS NULL;
 INSERT OR IGNORE INTO arena_strict_match_pool(entity_type,entity_id,owner_id,rating,games,random_key)
 SELECT 'data_card',NEW.id,NEW.user_id,1000,0,(abs(random()) % 4294967296) WHERE NEW.type='character' AND NEW.is_public=1 AND NEW.review_status='approved' AND NEW.deleted_at IS NULL;
END;
CREATE TRIGGER IF NOT EXISTS trg_strict_pool_card_delete AFTER DELETE ON data_cards BEGIN
 DELETE FROM arena_strict_match_pool WHERE entity_type='data_card' AND entity_id=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS trg_strict_pool_rating_insert AFTER INSERT ON arena_ratings WHEN NEW.queue='strict' BEGIN
 UPDATE arena_strict_match_pool SET rating=NEW.rating,games=NEW.games,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE entity_type=NEW.entity_type AND entity_id=NEW.entity_id;
END;
CREATE TRIGGER IF NOT EXISTS trg_strict_pool_rating_update AFTER UPDATE OF rating,games ON arena_ratings WHEN NEW.queue='strict' BEGIN
 UPDATE arena_strict_match_pool SET rating=NEW.rating,games=NEW.games,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE entity_type=NEW.entity_type AND entity_id=NEW.entity_id;
END;
CREATE TRIGGER IF NOT EXISTS trg_strict_pool_rating_delete AFTER DELETE ON arena_ratings WHEN OLD.queue='strict' BEGIN
 UPDATE arena_strict_match_pool SET rating=1000,games=0,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE entity_type=OLD.entity_type AND entity_id=OLD.entity_id;
END;
