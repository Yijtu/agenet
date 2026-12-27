-- agenet.si V2 A2A task state table (idempotent, zero breaking changes)

CREATE TABLE IF NOT EXISTS a2a_tasks (
  task_id TEXT PRIMARY KEY,
  context_id TEXT NOT NULL,
  goal_id TEXT,
  room_id TEXT,
  caller_device_id TEXT,
  state TEXT NOT NULL DEFAULT 'submitted',
  extensions_json TEXT NOT NULL DEFAULT '{}',
  pause_reason TEXT,
  drift_score REAL DEFAULT 0,
  message_summary TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_a2a_tasks_state ON a2a_tasks(state);
CREATE INDEX IF NOT EXISTS idx_a2a_tasks_room_id ON a2a_tasks(room_id);
