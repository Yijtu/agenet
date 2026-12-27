-- agenet.si V2 E2EE columns: X25519 device encryption keys & AES-256-GCM envelope fields
-- Note: SQLite does not support ALTER TABLE ... ADD COLUMN IF NOT EXISTS;
-- worker/d1.ts also runs ensureV2E2eeColumns() idempotently inside try/catch.

ALTER TABLE agents ADD COLUMN enc_pubkey TEXT;
ALTER TABLE device_bind_challenges ADD COLUMN enc_pubkey TEXT;
ALTER TABLE intents ADD COLUMN encrypted_payload TEXT;
ALTER TABLE intents ADD COLUMN wrapped_deks_json TEXT;
ALTER TABLE intents ADD COLUMN crypto_version INTEGER DEFAULT 0;
ALTER TABLE artifacts ADD COLUMN encrypted_markdown TEXT;
ALTER TABLE artifacts ADD COLUMN wrapped_deks_json TEXT;
