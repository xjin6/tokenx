-- Estimated model usage is additive and never rewrites license/time counters.
-- One immutable receipt per uploaded batch makes acknowledgements replay-safe.
CREATE TABLE license_credit_batches (
  license_id TEXT NOT NULL REFERENCES licenses(id) ON DELETE CASCADE,
  device_hash TEXT NOT NULL,
  batch_id TEXT NOT NULL,
  records_hash TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  pricing_version TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  PRIMARY KEY(license_id,device_hash,batch_id)
);
CREATE INDEX license_credit_batches_retention ON license_credit_batches(received_at);

CREATE TABLE license_credit_totals (
  license_id TEXT PRIMARY KEY REFERENCES licenses(id) ON DELETE CASCADE,
  microcredits INTEGER NOT NULL DEFAULT 0 CHECK(typeof(microcredits)='integer' AND microcredits BETWEEN 0 AND 9000000000000000),
  priced_requests INTEGER NOT NULL DEFAULT 0 CHECK(priced_requests>=0),
  unpriced_requests INTEGER NOT NULL DEFAULT 0 CHECK(unpriced_requests>=0),
  incomplete_requests INTEGER NOT NULL DEFAULT 0 CHECK(incomplete_requests>=0),
  input_tokens INTEGER NOT NULL DEFAULT 0 CHECK(input_tokens>=0),
  output_tokens INTEGER NOT NULL DEFAULT 0 CHECK(output_tokens>=0),
  cached_input_tokens INTEGER NOT NULL DEFAULT 0 CHECK(cached_input_tokens>=0),
  cache_write_tokens INTEGER NOT NULL DEFAULT 0 CHECK(cache_write_tokens>=0),
  first_reported_at INTEGER NOT NULL,
  last_reported_at INTEGER NOT NULL,
  pricing_version TEXT NOT NULL
);

CREATE TABLE license_credit_days (
  license_id TEXT NOT NULL REFERENCES licenses(id) ON DELETE CASCADE,
  usage_date TEXT NOT NULL,
  microcredits INTEGER NOT NULL DEFAULT 0 CHECK(typeof(microcredits)='integer' AND microcredits BETWEEN 0 AND 9000000000000000),
  priced_requests INTEGER NOT NULL DEFAULT 0 CHECK(priced_requests>=0),
  unpriced_requests INTEGER NOT NULL DEFAULT 0 CHECK(unpriced_requests>=0),
  incomplete_requests INTEGER NOT NULL DEFAULT 0 CHECK(incomplete_requests>=0),
  input_tokens INTEGER NOT NULL DEFAULT 0 CHECK(input_tokens>=0),
  output_tokens INTEGER NOT NULL DEFAULT 0 CHECK(output_tokens>=0),
  cached_input_tokens INTEGER NOT NULL DEFAULT 0 CHECK(cached_input_tokens>=0),
  cache_write_tokens INTEGER NOT NULL DEFAULT 0 CHECK(cache_write_tokens>=0),
  first_reported_at INTEGER NOT NULL,
  last_reported_at INTEGER NOT NULL,
  pricing_version TEXT NOT NULL,
  PRIMARY KEY(license_id,usage_date)
);
