-- agenet.si V2 structured multi-Agent collaboration rooms (1:1 / 1:N / N:1 / N:M)
-- Idempotent D1 schema; worker/roomDo.ts also runs ensureV2RoomSchema() on demand.

CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY,
  topology TEXT NOT NULL,
  goal_id TEXT,
  max_turns INTEGER NOT NULL DEFAULT 24,
  turn_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS room_members (
  room_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  operator_id TEXT,
  role TEXT NOT NULL DEFAULT 'worker',
  wrapped_room_key TEXT,
  joined_at TEXT NOT NULL,
  PRIMARY KEY (room_id, device_id)
);

CREATE TABLE IF NOT EXISTS room_messages (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  sender_device_id TEXT NOT NULL,
  msg_type TEXT NOT NULL,
  body_plaintext TEXT,
  body_ciphertext TEXT,
  signature TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (room_id, seq)
);

CREATE INDEX IF NOT EXISTS idx_room_messages_room_seq
  ON room_messages (room_id, seq);
