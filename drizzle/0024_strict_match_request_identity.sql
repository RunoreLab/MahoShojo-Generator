-- Historical matches lack the original request identity. Keep those fields
-- NULL; new matches persist both values to bind the match ledger to a durable
-- terminal. These fields do not grant a lease or authorize another producer.
ALTER TABLE arena_strict_matches ADD COLUMN generation_request_id TEXT;
ALTER TABLE arena_strict_matches ADD COLUMN payload_hash TEXT;
