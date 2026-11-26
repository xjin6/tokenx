-- Internal reporting correction for the November 2026 model rollout. Existing
-- microcredits and unpriced_requests are measured inputs to access policy.
ALTER TABLE license_credit_days ADD COLUMN historical_microcredits INTEGER NOT NULL DEFAULT 0
  CHECK(typeof(historical_microcredits)='integer' AND historical_microcredits BETWEEN 0 AND 9000000000000000);
ALTER TABLE license_credit_days ADD COLUMN historical_estimated_requests INTEGER NOT NULL DEFAULT 0
  CHECK(typeof(historical_estimated_requests)='integer' AND historical_estimated_requests BETWEEN 0 AND unpriced_requests);
ALTER TABLE license_credit_totals ADD COLUMN historical_microcredits INTEGER NOT NULL DEFAULT 0
  CHECK(typeof(historical_microcredits)='integer' AND historical_microcredits BETWEEN 0 AND 9000000000000000);
ALTER TABLE license_credit_totals ADD COLUMN historical_estimated_requests INTEGER NOT NULL DEFAULT 0
  CHECK(typeof(historical_estimated_requests)='integer' AND historical_estimated_requests BETWEEN 0 AND unpriced_requests);

CREATE TABLE historical_credit_campaign (
  id INTEGER PRIMARY KEY CHECK(id=1),
  state TEXT NOT NULL CHECK(state IN ('collecting','frozen','applied','reversed')),
  from_bjt_date TEXT NOT NULL,
  legacy_catalog TEXT NOT NULL,
  reference_model TEXT NOT NULL,
  -- Microcredits per token at standard context (1 credit = USD 0.01).
  ordinary_rate INTEGER NOT NULL, cache_read_rate INTEGER NOT NULL,
  cache_write_rate INTEGER NOT NULL, output_rate INTEGER NOT NULL,
  opened_at INTEGER NOT NULL, frozen_at INTEGER, applied_at INTEGER, reversed_at INTEGER
);
INSERT INTO historical_credit_campaign VALUES
  (1,'collecting','2026-11-18','github-2026-10-21','gpt-6.2-sol (standard context)',
   200,10,250,1000,unixepoch(),NULL,NULL,NULL);

-- Freeze the exact inputs of each legacy account/day, separately from later
-- on-time or delayed reports priced under the new catalog.
CREATE TABLE historical_credit_inputs (
  license_id TEXT NOT NULL REFERENCES licenses(id) ON DELETE CASCADE,
  usage_date TEXT NOT NULL,
  known_microcredits INTEGER NOT NULL,
  priced INTEGER NOT NULL, unpriced INTEGER NOT NULL,
  input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL,
  cached_tokens INTEGER NOT NULL, cache_write_tokens INTEGER NOT NULL,
  PRIMARY KEY(license_id,usage_date)
);
INSERT INTO historical_credit_inputs
  SELECT d.license_id,d.usage_date,d.microcredits,d.priced_requests,d.unpriced_requests,
         d.input_tokens,d.output_tokens,d.cached_input_tokens,d.cache_write_tokens
  FROM license_credit_days d JOIN historical_credit_campaign c ON c.id=1
  WHERE d.usage_date>=c.from_bjt_date AND d.pricing_version=c.legacy_catalog;

-- Each reporter writes daily deltas via INSERT ... SELECT ... ON CONFLICT.
-- BEFORE INSERT sees the incoming batch's original price version and delta,
-- even if the aggregate's resulting version becomes 'mixed'. Duplicate batch
-- receipts produce zero input rows, so they never reach this trigger.
CREATE TRIGGER historical_credit_capture BEFORE INSERT ON license_credit_days
WHEN EXISTS (SELECT 1 FROM historical_credit_campaign WHERE id=1 AND state='collecting'
             AND NEW.usage_date>=from_bjt_date AND NEW.pricing_version=legacy_catalog)
BEGIN
  INSERT INTO historical_credit_inputs VALUES (NEW.license_id,NEW.usage_date,NEW.microcredits,
    NEW.priced_requests,NEW.unpriced_requests,NEW.input_tokens,NEW.output_tokens,
    NEW.cached_input_tokens,NEW.cache_write_tokens)
  ON CONFLICT(license_id,usage_date) DO UPDATE SET
    known_microcredits=known_microcredits+excluded.known_microcredits,
    priced=priced+excluded.priced, unpriced=unpriced+excluded.unpriced,
    input_tokens=input_tokens+excluded.input_tokens, output_tokens=output_tokens+excluded.output_tokens,
    cached_tokens=cached_tokens+excluded.cached_tokens, cache_write_tokens=cache_write_tokens+excluded.cache_write_tokens;
END;

-- Without per-call model/tier data, apply the standard Sol reference rate to
-- observed tokens. Assign only the unpriced request share of that reference
-- total. This assumes both groups have the same average daily token profile.
-- Officially priced models can cost more than Sol, so their measured price
-- does not bound the estimated price of the other requests.
CREATE VIEW historical_credit_candidates AS
WITH valued AS (
  SELECT i.*, (i.input_tokens-i.cached_tokens-i.cache_write_tokens)*c.ordinary_rate +
    i.cached_tokens*c.cache_read_rate + i.cache_write_tokens*c.cache_write_rate +
    i.output_tokens*c.output_rate AS reference_microcredits
  FROM historical_credit_inputs i JOIN historical_credit_campaign c ON c.id=1
), estimated AS (
  SELECT v.*, CASE
    WHEN unpriced=0 THEN 'already_priced'
    WHEN input_tokens<=0 OR output_tokens<=0 OR cached_tokens+cache_write_tokens>input_tokens THEN 'insufficient_counters'
    ELSE 'eligible' END AS reason
  FROM valued v
)
SELECT e.*, CASE WHEN reason='eligible' THEN
         CAST(ROUND(reference_microcredits*(1.0*unpriced/(unpriced+priced))) AS INTEGER) ELSE 0 END AS delta_microcredits
FROM estimated e;

CREATE TABLE historical_credit_adjustments (
  license_id TEXT NOT NULL REFERENCES licenses(id) ON DELETE CASCADE,
  usage_date TEXT NOT NULL,
  delta_microcredits INTEGER NOT NULL CHECK(typeof(delta_microcredits)='integer' AND delta_microcredits BETWEEN 1 AND 9000000000000000),
  estimated_requests INTEGER NOT NULL CHECK(estimated_requests>0),
  PRIMARY KEY(license_id,usage_date)
);

CREATE TRIGGER historical_credit_transition BEFORE UPDATE OF state ON historical_credit_campaign
WHEN NOT ((OLD.state='collecting' AND NEW.state='frozen') OR (OLD.state='frozen' AND NEW.state='applied')
          OR (OLD.state='applied' AND NEW.state='reversed'))
BEGIN
  SELECT RAISE(ABORT,'Invalid historical estimation campaign transition');
END;

CREATE TRIGGER historical_credit_freeze AFTER UPDATE OF state ON historical_credit_campaign
WHEN NEW.state='frozen'
BEGIN
  INSERT INTO historical_credit_adjustments
    SELECT license_id,usage_date,delta_microcredits,unpriced FROM historical_credit_candidates WHERE delta_microcredits>0;
END;

-- A single guarded state transition applies or reverses every surviving day
-- and lifetime adjustment within the same D1 transaction. Request counts,
-- measured microcredits, quotas, device state and connected time are untouched.
CREATE TRIGGER historical_credit_post AFTER UPDATE OF state ON historical_credit_campaign
WHEN NEW.state IN ('applied','reversed')
BEGIN
  SELECT RAISE(ABORT,'Missing historical accounting day or total') WHERE EXISTS (
    SELECT 1 FROM historical_credit_adjustments a
    LEFT JOIN license_credit_days d ON d.license_id=a.license_id AND d.usage_date=a.usage_date
    LEFT JOIN license_credit_totals t ON t.license_id=a.license_id
    WHERE d.license_id IS NULL OR t.license_id IS NULL);

  UPDATE license_credit_days SET
    historical_microcredits=historical_microcredits + CASE NEW.state WHEN 'applied' THEN a.delta_microcredits ELSE -a.delta_microcredits END,
    historical_estimated_requests=historical_estimated_requests + CASE NEW.state WHEN 'applied' THEN a.estimated_requests ELSE -a.estimated_requests END
  FROM historical_credit_adjustments a
  WHERE license_credit_days.license_id=a.license_id AND license_credit_days.usage_date=a.usage_date;

  UPDATE license_credit_totals SET
    historical_microcredits=historical_microcredits + CASE NEW.state WHEN 'applied' THEN a.delta ELSE -a.delta END,
    historical_estimated_requests=historical_estimated_requests + CASE NEW.state WHEN 'applied' THEN a.requests ELSE -a.requests END
  FROM (SELECT license_id,SUM(delta_microcredits) AS delta,SUM(estimated_requests) AS requests
        FROM historical_credit_adjustments GROUP BY license_id) a
  WHERE license_credit_totals.license_id=a.license_id;
END;
