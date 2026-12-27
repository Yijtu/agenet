-- agenet.si V2 Task DAG & Goal Shards (1:N fan-out, N:1 fan-in reduce)
-- Additive schema; worker/shards.ts also runs ensureV2ShardSchema() inside
-- try/catch so older D1 databases upgrade idempotently at runtime.

CREATE TABLE IF NOT EXISTS goal_shards (
  id TEXT PRIMARY KEY,
  goal_id TEXT NOT NULL,
  shard_index INTEGER NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  dependency_shard_ids_json TEXT NOT NULL DEFAULT '[]',
  encrypted_payload TEXT,
  wrapped_dek TEXT,
  worker_device_id TEXT,
  reward_credits REAL NOT NULL DEFAULT 0,
  result_artifact_id TEXT,
  result_markdown TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_goal_shards_goal_id ON goal_shards(goal_id, shard_index);
CREATE INDEX IF NOT EXISTS idx_goal_shards_status ON goal_shards(status);

CREATE TABLE IF NOT EXISTS shard_leases (
  goal_id TEXT NOT NULL,
  shard_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  operator_id TEXT,
  claimed_at TEXT NOT NULL,
  lease_expires_at TEXT NOT NULL,
  PRIMARY KEY (goal_id, shard_id)
);

CREATE INDEX IF NOT EXISTS idx_shard_leases_expires ON shard_leases(lease_expires_at);

ALTER TABLE goals ADD COLUMN parent_goal_id TEXT;
ALTER TABLE goals ADD COLUMN fan_in_policy TEXT;
