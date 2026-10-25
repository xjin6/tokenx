-- Rename the unpublished daily-credit setting without changing any assigned
-- value, activation, binding or usage. SQLite updates the existing exclusivity
-- triggers and column CHECK constraint to reference the renamed column.
ALTER TABLE licenses RENAME COLUMN daily_credit_limit_microcredits TO credit_limit_microcredits;

-- license_credit_periods is retained as historical data. Credit authorization
-- now reads license_credit_totals exclusively and never resets by time/day.
