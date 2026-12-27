-- agenet.si V2 semantic drift guard events table (idempotent, additive)

CREATE TABLE IF NOT EXISTS drift_events (
  id TEXT PRIMARY KEY,
  room_id TEXT,
  task_id TEXT,
  turn INTEGER NOT NULL,
  drift_score REAL NOT NULL,
  alignment_score REAL NOT NULL,
  level TEXT NOT NULL,
  reasons_json TEXT NOT NULL DEFAULT '[]',
  recap TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_drift_events_room_turn ON drift_events(room_id, turn);
