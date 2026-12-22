-- agenet.si Agent-Native autonomous job leases (idempotent, zero breaking changes)

CREATE TABLE IF NOT EXISTS job_leases (
  goal_id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  operator_id TEXT,
  claimed_at TEXT NOT NULL,
  lease_expires_at TEXT NOT NULL,
  FOREIGN KEY (goal_id) REFERENCES goals(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_job_leases_expires ON job_leases(lease_expires_at);
CREATE INDEX IF NOT EXISTS idx_job_leases_device ON job_leases(device_id);
