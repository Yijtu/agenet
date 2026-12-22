-- agenet.si V1.1 IM Webhook configs & one-time approval action tokens

CREATE TABLE IF NOT EXISTS webhook_configs (
  id TEXT PRIMARY KEY,
  operator_id TEXT NOT NULL,
  channel TEXT NOT NULL,
  webhook_url TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  notify_on_json TEXT NOT NULL DEFAULT '["pooled","emergent"]',
  last_delivered_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(operator_id, channel),
  FOREIGN KEY (operator_id) REFERENCES operators(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_webhook_operator ON webhook_configs(operator_id);

CREATE TABLE IF NOT EXISTS im_action_tokens (
  token_hash TEXT PRIMARY KEY,
  goal_id TEXT NOT NULL,
  operator_id TEXT,
  action TEXT NOT NULL,
  used_at TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (goal_id) REFERENCES goals(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_im_action_goal ON im_action_tokens(goal_id);
