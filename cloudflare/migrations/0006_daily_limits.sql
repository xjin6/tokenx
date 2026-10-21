-- Existing identities, bindings and cumulative counters are retained verbatim.
-- NULL means unlimited; historical cumulative time is never split into days.
ALTER TABLE licenses ADD COLUMN daily_limit_seconds INTEGER;
ALTER TABLE licenses ADD COLUMN daily_reset_minute INTEGER NOT NULL DEFAULT 0;
ALTER TABLE licenses ADD COLUMN daily_pending_reset_minute INTEGER;
ALTER TABLE licenses ADD COLUMN daily_reset_effective_at INTEGER;
ALTER TABLE licenses ADD COLUMN daily_reset_anchor_at INTEGER;
ALTER TABLE licenses ADD COLUMN daily_settings_version INTEGER NOT NULL DEFAULT 0;

CREATE TABLE license_daily_state (
  license_id TEXT PRIMARY KEY REFERENCES licenses(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL DEFAULT 0,
  operation_id TEXT NOT NULL DEFAULT '',
  state_json TEXT NOT NULL DEFAULT '{}'
);
INSERT INTO license_daily_state(license_id) SELECT id FROM licenses;
CREATE TRIGGER licenses_daily_state AFTER INSERT ON licenses BEGIN
  INSERT INTO license_daily_state(license_id) VALUES(NEW.id);
END;

CREATE TABLE license_daily_periods (
  license_id TEXT NOT NULL REFERENCES licenses(id) ON DELETE CASCADE,
  period_start INTEGER NOT NULL,
  period_end INTEGER NOT NULL,
  reset_minute INTEGER NOT NULL,
  limit_seconds INTEGER,
  used_seconds INTEGER NOT NULL DEFAULT 0 CHECK(used_seconds >= 0),
  first_reported_at INTEGER NOT NULL,
  last_reported_at INTEGER NOT NULL,
  PRIMARY KEY(license_id,period_start)
);
CREATE INDEX license_daily_history ON license_daily_periods(license_id,period_end);

-- Remember completed run IDs so replaying an old signed start cannot reopen it.
CREATE TABLE license_daily_runs (
  license_id TEXT NOT NULL REFERENCES licenses(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL,
  binding_version INTEGER NOT NULL,
  sequence INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(license_id,run_id)
);
