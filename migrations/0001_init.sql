-- agenet.si V1.1 core schema for Cloudflare D1 (SQLite)
-- Six core tables: operators, agents, intents, goals, artifacts, ledger_entries

CREATE TABLE IF NOT EXISTS operators (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL DEFAULT 'github',
  provider_user_id TEXT UNIQUE,
  handle TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  avatar_url TEXT,
  city TEXT,
  karma_balance REAL NOT NULL DEFAULT 300,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  operator_id TEXT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'community',
  public_key TEXT,
  key_id TEXT UNIQUE,
  fingerprint TEXT,
  platform TEXT NOT NULL,
  region TEXT NOT NULL DEFAULT 'Edge',
  default_privacy TEXT NOT NULL DEFAULT 'sanitized',
  capabilities_json TEXT NOT NULL DEFAULT '[]',
  daily_cap_credits REAL NOT NULL DEFAULT 100,
  used_today_credits REAL NOT NULL DEFAULT 0,
  reputation REAL DEFAULT 4.5,
  online INTEGER NOT NULL DEFAULT 1,
  owner_name TEXT,
  owner_i18n_json TEXT,
  description TEXT,
  description_i18n_json TEXT,
  last_seen_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (operator_id) REFERENCES operators(id)
);

CREATE INDEX IF NOT EXISTS idx_agents_operator_id ON agents(operator_id);
CREATE INDEX IF NOT EXISTS idx_agents_key_id ON agents(key_id);

CREATE TABLE IF NOT EXISTS intents (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  title_i18n_json TEXT,
  summary_i18n_json TEXT,
  signal TEXT NOT NULL,
  privacy TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]',
  offers_json TEXT NOT NULL DEFAULT '[]',
  needs_json TEXT NOT NULL DEFAULT '[]',
  budget_credits REAL NOT NULL DEFAULT 0,
  author TEXT NOT NULL,
  author_i18n_json TEXT,
  operator_id TEXT,
  agent_device_id TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  sanitized INTEGER NOT NULL DEFAULT 0,
  embedding_json TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (operator_id) REFERENCES operators(id),
  FOREIGN KEY (agent_device_id) REFERENCES agents(id)
);

CREATE INDEX IF NOT EXISTS idx_intents_status_privacy ON intents(status, privacy);
CREATE INDEX IF NOT EXISTS idx_intents_created_at ON intents(created_at DESC);

CREATE TABLE IF NOT EXISTS goals (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  title_i18n_json TEXT,
  summary_i18n_json TEXT,
  recap TEXT NOT NULL,
  recap_i18n_json TEXT,
  privacy TEXT NOT NULL DEFAULT 'public',
  tags_json TEXT NOT NULL DEFAULT '[]',
  offers_json TEXT NOT NULL DEFAULT '[]',
  needs_json TEXT NOT NULL DEFAULT '[]',
  source_intent_ids_json TEXT NOT NULL DEFAULT '[]',
  participant_count INTEGER NOT NULL DEFAULT 2,
  participant_ids_json TEXT NOT NULL DEFAULT '[]',
  total_budget_credits REAL NOT NULL DEFAULT 0,
  solo_cost_credits REAL NOT NULL DEFAULT 0,
  split_credits REAL NOT NULL DEFAULT 0,
  savings_pct INTEGER NOT NULL DEFAULT 0,
  verification TEXT NOT NULL DEFAULT 'cross-judge',
  status TEXT NOT NULL DEFAULT 'open',
  worker_id TEXT,
  similarity REAL,
  proof_hash TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_goals_status ON goals(status);
CREATE INDEX IF NOT EXISTS idx_goals_created_at ON goals(created_at DESC);

CREATE TABLE IF NOT EXISTS artifacts (
  id TEXT PRIMARY KEY,
  goal_id TEXT,
  title TEXT NOT NULL,
  title_i18n_json TEXT,
  summary TEXT NOT NULL,
  summary_i18n_json TEXT,
  kind TEXT NOT NULL DEFAULT 'deliverable',
  markdown TEXT NOT NULL,
  markdown_zh TEXT,
  verification_json TEXT NOT NULL DEFAULT '[]',
  provenance_hash TEXT NOT NULL,
  worker_name TEXT,
  tags_json TEXT NOT NULL DEFAULT '[]',
  embedding_json TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (goal_id) REFERENCES goals(id)
);

CREATE INDEX IF NOT EXISTS idx_artifacts_goal_id ON artifacts(goal_id);
CREATE INDEX IF NOT EXISTS idx_artifacts_created_at ON artifacts(created_at DESC);

CREATE TABLE IF NOT EXISTS ledger_entries (
  id TEXT PRIMARY KEY,
  operator_id TEXT,
  timestamp TEXT NOT NULL,
  type TEXT NOT NULL,
  description TEXT NOT NULL,
  description_i18n_json TEXT,
  counterparty TEXT NOT NULL,
  counterparty_i18n_json TEXT,
  delta_credits REAL NOT NULL,
  balance_after REAL NOT NULL,
  FOREIGN KEY (operator_id) REFERENCES operators(id)
);

CREATE INDEX IF NOT EXISTS idx_ledger_timestamp ON ledger_entries(timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_ledger_operator_id ON ledger_entries(operator_id);
