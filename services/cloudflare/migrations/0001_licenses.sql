CREATE TABLE sources (
  id TEXT PRIMARY KEY,
  secret_name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  cached_token TEXT,
  token_expires INTEGER NOT NULL DEFAULT 0,
  minted_at INTEGER NOT NULL DEFAULT 0,
  lock_until INTEGER NOT NULL DEFAULT 0
);
INSERT INTO sources (id, secret_name) VALUES ('default', 'COPILOT_GITHUB_TOKEN');
CREATE TABLE licenses (
  id TEXT PRIMARY KEY,
  code_digest TEXT NOT NULL UNIQUE,
  prefix TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled','replaced')),
  expires_at INTEGER,
  source_id TEXT NOT NULL REFERENCES sources(id),
  device_key TEXT,
  device_hash TEXT,
  binding_version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  last_verified_at INTEGER,
  last_challenge_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE challenges (
  id TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX challenges_expiry ON challenges(expires_at);
CREATE TABLE admin_events (
  id INTEGER PRIMARY KEY,
  action TEXT NOT NULL,
  license_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
