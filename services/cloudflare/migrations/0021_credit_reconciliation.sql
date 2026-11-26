-- Provisional amounts are included in microcredits and priced_requests. A
-- published rate can replace that portion without counting a request twice.
ALTER TABLE license_credit_totals ADD COLUMN provisional_microcredits INTEGER NOT NULL DEFAULT 0 CHECK(provisional_microcredits>=0);
ALTER TABLE license_credit_totals ADD COLUMN provisional_requests INTEGER NOT NULL DEFAULT 0 CHECK(provisional_requests>=0);
ALTER TABLE license_credit_totals ADD COLUMN reconciliation_revision INTEGER NOT NULL DEFAULT 0 CHECK(reconciliation_revision>=0);
ALTER TABLE license_credit_days ADD COLUMN provisional_microcredits INTEGER NOT NULL DEFAULT 0 CHECK(provisional_microcredits>=0);
ALTER TABLE license_credit_days ADD COLUMN provisional_requests INTEGER NOT NULL DEFAULT 0 CHECK(provisional_requests>=0);

-- Pack the (at most 50) measurements for one signed batch/model/Beijing day.
-- Individual counts are needed because both the tier and rounding apply per
-- request. No text, device identity, or model response is stored here.
CREATE TABLE credit_repricing_groups (
  id INTEGER PRIMARY KEY,
  license_id TEXT NOT NULL REFERENCES licenses(id) ON DELETE CASCADE,
  operation_id TEXT NOT NULL,
  usage_date TEXT NOT NULL,
  model TEXT NOT NULL,
  reference_model TEXT,
  request_count INTEGER NOT NULL CHECK(request_count BETWEEN 1 AND 50),
  original_microcredits INTEGER NOT NULL CHECK(original_microcredits>=0),
  original_incomplete INTEGER NOT NULL CHECK(original_incomplete BETWEEN 0 AND request_count),
  original_version TEXT NOT NULL,
  checked_version TEXT NOT NULL,
  samples TEXT,
  official_model TEXT,
  official_microcredits INTEGER CHECK(official_microcredits>=0),
  official_incomplete INTEGER CHECK(official_incomplete BETWEEN 0 AND request_count),
  CHECK((official_microcredits IS NULL AND samples IS NOT NULL AND official_model IS NULL AND official_incomplete IS NULL)
     OR (official_microcredits IS NOT NULL AND samples IS NULL AND official_model IS NOT NULL AND official_incomplete IS NOT NULL)),
  UNIQUE(license_id,operation_id,usage_date,model)
);
CREATE INDEX credit_repricing_pending ON credit_repricing_groups(checked_version,id) WHERE official_microcredits IS NULL;

-- A single conditional settlement writes the audit entry and both aggregates
-- atomically. A negative delta is a refund of part of the initial estimate.
CREATE TRIGGER settle_credit_repricing_group AFTER UPDATE OF official_microcredits ON credit_repricing_groups
WHEN OLD.official_microcredits IS NULL AND NEW.official_microcredits IS NOT NULL
BEGIN
  UPDATE license_credit_days SET
    microcredits = microcredits - OLD.original_microcredits + NEW.official_microcredits,
    priced_requests = priced_requests + CASE WHEN OLD.reference_model IS NULL THEN OLD.request_count ELSE 0 END,
    unpriced_requests = unpriced_requests - CASE WHEN OLD.reference_model IS NULL THEN OLD.request_count ELSE 0 END,
    provisional_requests = provisional_requests - CASE WHEN OLD.reference_model IS NOT NULL THEN OLD.request_count ELSE 0 END,
    provisional_microcredits = provisional_microcredits - OLD.original_microcredits,
    incomplete_requests = incomplete_requests - OLD.original_incomplete + NEW.official_incomplete,
    pricing_version = CASE WHEN pricing_version=NEW.checked_version THEN pricing_version ELSE 'mixed' END
  WHERE license_id=OLD.license_id AND usage_date=OLD.usage_date;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'missing credit day for reconciliation') END;
  UPDATE license_credit_totals SET
    microcredits = microcredits - OLD.original_microcredits + NEW.official_microcredits,
    priced_requests = priced_requests + CASE WHEN OLD.reference_model IS NULL THEN OLD.request_count ELSE 0 END,
    unpriced_requests = unpriced_requests - CASE WHEN OLD.reference_model IS NULL THEN OLD.request_count ELSE 0 END,
    provisional_requests = provisional_requests - CASE WHEN OLD.reference_model IS NOT NULL THEN OLD.request_count ELSE 0 END,
    provisional_microcredits = provisional_microcredits - OLD.original_microcredits,
    incomplete_requests = incomplete_requests - OLD.original_incomplete + NEW.official_incomplete,
    reconciliation_revision = reconciliation_revision + 1,
    pricing_version = CASE WHEN pricing_version=NEW.checked_version THEN pricing_version ELSE 'mixed' END
  WHERE license_id=OLD.license_id;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'missing credit total for reconciliation') END;
END;
