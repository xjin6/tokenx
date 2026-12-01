-- A reset starts a new accounting era without invalidating activation codes or
-- device bindings. Late client batches from before this boundary are receipted
-- for idempotence but do not repopulate cleared online usage.
ALTER TABLE licenses ADD COLUMN usage_reset_at INTEGER NOT NULL DEFAULT 0
  CHECK(typeof(usage_reset_at)='integer' AND usage_reset_at>=0);
