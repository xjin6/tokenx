-- Every GitHub Secret generation owns its own cache and validation state.
-- Legacy source caches deliberately have no path into this table.
CREATE TABLE source_credential_cache (
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  fingerprint TEXT NOT NULL,
  cached_token TEXT,
  token_expires INTEGER NOT NULL DEFAULT 0,
  checked_at INTEGER NOT NULL DEFAULT 0,
  invalid_code TEXT,
  error_code TEXT,
  retry_after INTEGER NOT NULL DEFAULT 0,
  lock_token TEXT,
  lock_until INTEGER NOT NULL DEFAULT 0,
  usage_json TEXT,
  usage_checked_at INTEGER NOT NULL DEFAULT 0,
  usage_error TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(source_id,fingerprint)
);
CREATE INDEX source_credential_cache_updated ON source_credential_cache(updated_at);
