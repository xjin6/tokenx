-- Quota mode is derived from these mutually exclusive limits. Existing time
-- policies and every code, binding, expiration and usage counter are retained.
ALTER TABLE licenses ADD COLUMN daily_credit_limit_microcredits INTEGER
  CHECK(daily_credit_limit_microcredits IS NULL OR
    (typeof(daily_credit_limit_microcredits)='integer' AND daily_credit_limit_microcredits>0 AND daily_credit_limit_microcredits<=1000000000000));
CREATE TRIGGER licenses_quota_exclusive_insert BEFORE INSERT ON licenses
WHEN NEW.daily_limit_seconds IS NOT NULL AND NEW.daily_credit_limit_microcredits IS NOT NULL
BEGIN SELECT RAISE(ABORT,'quota modes are mutually exclusive'); END;
CREATE TRIGGER licenses_quota_exclusive_update BEFORE UPDATE OF daily_limit_seconds,daily_credit_limit_microcredits ON licenses
WHEN NEW.daily_limit_seconds IS NOT NULL AND NEW.daily_credit_limit_microcredits IS NOT NULL
BEGIN SELECT RAISE(ABORT,'quota modes are mutually exclusive'); END;

-- Calendar-day summaries remain for historical charts. These counters use
-- each account's configured reset period, including short transition periods.
CREATE TABLE license_credit_periods (
  license_id TEXT NOT NULL REFERENCES licenses(id) ON DELETE CASCADE,
  period_start INTEGER NOT NULL,
  period_end INTEGER NOT NULL,
  microcredits INTEGER NOT NULL DEFAULT 0 CHECK(typeof(microcredits)='integer' AND microcredits BETWEEN 0 AND 9000000000000000),
  priced_requests INTEGER NOT NULL DEFAULT 0 CHECK(priced_requests>=0),
  unpriced_requests INTEGER NOT NULL DEFAULT 0 CHECK(unpriced_requests>=0),
  incomplete_requests INTEGER NOT NULL DEFAULT 0 CHECK(incomplete_requests>=0),
  first_reported_at INTEGER NOT NULL,
  last_reported_at INTEGER NOT NULL,
  PRIMARY KEY(license_id,period_start)
);
CREATE INDEX license_credit_current_period ON license_credit_periods(license_id,period_end);
