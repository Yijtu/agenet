-- agenet.si V2 Commit-Reveal Delivery & Cross-Judge Verification (idempotent, additive)

CREATE TABLE IF NOT EXISTS artifact_commits (
  id TEXT PRIMARY KEY,
  goal_id TEXT,
  shard_id TEXT,
  worker_device_id TEXT NOT NULL,
  operator_id TEXT,
  commit_hash TEXT NOT NULL,
  salt_hint TEXT,
  escrow_credits REAL NOT NULL DEFAULT 0,
  revealed_markdown TEXT,
  status TEXT NOT NULL DEFAULT 'committed',
  created_at TEXT NOT NULL,
  revealed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_artifact_commits_status ON artifact_commits(status);
CREATE INDEX IF NOT EXISTS idx_artifact_commits_goal_id ON artifact_commits(goal_id);
CREATE INDEX IF NOT EXISTS idx_artifact_commits_worker ON artifact_commits(worker_device_id);

CREATE TABLE IF NOT EXISTS verification_verdicts (
  id TEXT PRIMARY KEY,
  commit_id TEXT NOT NULL,
  verifier_device_id TEXT,
  score REAL NOT NULL,
  verdict TEXT NOT NULL,
  reasons_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_verification_verdicts_commit_id ON verification_verdicts(commit_id);
