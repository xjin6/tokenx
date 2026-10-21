-- One cumulative counter per activation code; no prompts or response content.
CREATE TABLE license_usage (
  license_id TEXT PRIMARY KEY REFERENCES licenses(id) ON DELETE CASCADE,
  total_seconds INTEGER NOT NULL DEFAULT 0,
  last_seen_at INTEGER,
  active INTEGER NOT NULL DEFAULT 0,
  run_id TEXT NOT NULL,
  sequence INTEGER NOT NULL,
  sent_at INTEGER NOT NULL,
  binding_version INTEGER NOT NULL
);
